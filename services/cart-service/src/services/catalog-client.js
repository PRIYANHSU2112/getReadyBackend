import axios from 'axios';
import { logger } from '@getready/logger';
import { config } from '../config/index.js';
import { NotFoundError, ErrorCodes } from '@getready/errors';

const KIT_CACHE_TTL_MS = 60000;

/**
 * Bookable = approved, active and not soft-deleted. Anything else must not be
 * addable to a cart at its stored price.
 */
export function isBookableCatalogItem(item) {
  return Boolean(item && item.isActive !== false && !item.deletedAt && (item.status ?? 'APPROVED') === 'APPROVED');
}

export class CatalogClient {
  constructor(baseUrl = config.catalogServiceUrl) {
    this.client = axios.create({
      baseURL: baseUrl,
      timeout: 5000,
    });
    this.kitCache = null;
  }

  async getServiceById(serviceId) {
    try {
      const response = await this.client.get(`/api/v1/services/${serviceId}`);
      const service = response.data?.data || null;
      if (!isBookableCatalogItem(service)) {
        throw new NotFoundError('Service is not available for booking', ErrorCodes.SERVICE_UNAVAILABLE_STATUS);
      }
      return service;
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      if (err.response?.status === 404 || err.response?.status === 400) {
        throw new NotFoundError('Service not found');
      }
      logger.error({ err: err.message, serviceId }, 'Failed to fetch service from Catalog Service');
      throw err;
    }
  }

  // The public package route already returns only approved, active packages.
  async getPackageById(packageId) {
    try {
      const response = await this.client.get(`/api/v1/packages/public/${packageId}`);
      const pkg = response.data?.data || null;
      if (!isBookableCatalogItem(pkg)) {
        throw new NotFoundError('Package is not available for booking', ErrorCodes.SERVICE_UNAVAILABLE_STATUS);
      }
      return pkg;
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      if (err.response?.status === 404 || err.response?.status === 400) {
        throw new NotFoundError('Package not found');
      }
      logger.error({ err: err.message, packageId }, 'Failed to fetch package from Catalog Service');
      throw err;
    }
  }

  async getDefaultHygieneKit() {
    if (this.kitCache && Date.now() < this.kitCache.expiresAt) {
      return this.kitCache.data;
    }
    try {
      const response = await this.client.get('/api/v1/hygiene-kits/default');
      const kit = response.data?.data || null;
      this.kitCache = { data: kit, expiresAt: Date.now() + KIT_CACHE_TTL_MS };
      return kit;
    } catch (err) {
      logger.warn({ err: err.message }, 'Could not fetch default hygiene kit from Catalog Service');
      return null;
    }
  }
}
