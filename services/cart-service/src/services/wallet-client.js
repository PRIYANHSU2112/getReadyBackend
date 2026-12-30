import axios from 'axios';
import { logger } from '@getready/logger';
import { config } from '../config/index.js';

const RULES_CACHE_TTL_MS = 60000;

/**
 * Reads the customer's wallet balances and the loyalty redemption rules from
 * wallet-service (the single points ledger), so the cart never trusts client balances.
 */
export class WalletClient {
  constructor(baseUrl = config.walletServiceUrl) {
    this.client = axios.create({
      baseURL: baseUrl,
      timeout: 3000,
    });
    this.rulesCache = null;
  }

  async getBalances(userId) {
    if (!userId) return null;
    try {
      const response = await this.client.get('/api/v1/wallet/me', {
        headers: { 'x-user-id': String(userId), 'x-user-role': 'customer' },
      });
      const wallet = response.data?.data || {};
      return {
        balance: Number(wallet.balance || 0),
        points: Number(wallet.points || 0),
        cashbackBalance: Number(wallet.cashbackBalance || 0),
      };
    } catch (err) {
      logger.warn({ err: err.message, userId }, 'Could not fetch wallet balances; treating balances as zero');
      return null;
    }
  }

  async getLoyaltyRules() {
    if (this.rulesCache && Date.now() < this.rulesCache.expiresAt) {
      return this.rulesCache.data;
    }
    try {
      const response = await this.client.get('/api/v1/wallet/loyalty-rules');
      const rules = response.data?.data || null;
      if (rules) {
        this.rulesCache = { data: rules, expiresAt: Date.now() + RULES_CACHE_TTL_MS };
      }
      return rules;
    } catch (err) {
      logger.warn({ err: err.message }, 'Could not fetch loyalty rules from wallet-service');
      return null;
    }
  }
}

export const walletClient = new WalletClient();
export default walletClient;
