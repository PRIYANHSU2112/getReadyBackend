import { getPropagationHeaders } from '@getready/tracing';
import { logger } from '@getready/logger';

export class UserClient {
  /**
   * @param {string} baseUrl - e.g. "http://localhost:3002"
   */
  constructor(baseUrl = 'http://localhost:3002') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async findOrCreateBeauticianUser(userData) {
    try {
      // 1. Try to find or create mobile user with role 'beautician'
      const payload = {
        name: userData.name || 'Professional Partner',
        phone: userData.phone,
        email: userData.email || undefined,
        role: 'beautician',
        gender: userData.gender || 'FEMALE',
        dob: userData.dob || undefined,
        languages: userData.languages || ['Hindi', 'English'],
        profileImage: userData.profilePhoto || undefined,
      };

      const res = await fetch(`${this.baseUrl}/api/v1/users/internal/find-or-create-mobile`, {
        method: 'POST',
        headers: getPropagationHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        const json = await res.json();
        return json.data;
      }

      // If already exists or error, try fetching user by id or create directly
      const createRes = await fetch(`${this.baseUrl}/api/v1/users`, {
        method: 'POST',
        headers: getPropagationHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });

      if (createRes.ok) {
        const json = await createRes.json();
        return json.data;
      }

      const err = await res.json().catch(() => ({}));
      logger.warn({ err, phone: userData.phone }, 'UserClient: findOrCreateBeauticianUser fallback');
      return null;
    } catch (err) {
      logger.error({ err, phone: userData.phone }, 'UserClient: findOrCreateBeauticianUser network error');
      return null;
    }
  }

  /**
   * Patches identity fields the user record owns (gender, dob, ...).
   * `x-user-id` is forwarded so user-service applies its own ownership checks.
   * Returns null on failure so callers can surface the error.
   */
  async updateUser(userId, data) {
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/users/${userId}`, {
        method: 'PATCH',
        headers: getPropagationHeaders({ 'Content-Type': 'application/json', 'x-user-id': userId }),
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        logger.warn({ err, userId, status: res.status }, 'UserClient: updateUser rejected by user-service');
        return null;
      }
      const json = await res.json();
      return json.data || null;
    } catch (err) {
      logger.error({ err, userId }, 'UserClient: updateUser network error');
      return null;
    }
  }

  // Ids of beautician users whose name/email/phone match the term (names live in user-service)
  async searchUserIds(term, limit = 50) {
    try {
      const qs = new URLSearchParams({ role: 'beautician', search: term, limit: String(limit) });
      const res = await fetch(`${this.baseUrl}/api/v1/users?${qs}`, {
        method: 'GET',
        headers: getPropagationHeaders(),
      });
      if (!res.ok) return [];
      const json = await res.json();
      const items = Array.isArray(json.data) ? json.data : json.data?.items || [];
      return items.map((u) => String(u._id || u.id));
    } catch (err) {
      logger.warn({ err: err.message }, 'UserClient: searchUserIds failed');
      return [];
    }
  }

  async getUserById(userId) {
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/users/${userId}`, {
        method: 'GET',
        headers: getPropagationHeaders({ 'x-user-id': userId }),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json.data || null;
    } catch (err) {
      logger.error({ err, userId }, 'UserClient: getUserById failed');
      return null;
    }
  }
}
