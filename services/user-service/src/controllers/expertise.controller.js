import { ApiResponse } from '@getready/errors';

export class ExpertiseController {
  constructor(expertiseService) {
    this.expertiseService = expertiseService;
  }

  getMyExpertise = async (req, res) => {
    const userId = req.user?.userId || req.headers['x-user-id'];
    const data = await this.expertiseService.getMyExpertise(userId);
    return ApiResponse.success(res, data);
  };

  getAdminConfig = async (_req, res) => {
    const data = await this.expertiseService.getOrCreateConfig();
    return ApiResponse.success(res, data);
  };

  updateAdminConfig = async (req, res) => {
    const data = await this.expertiseService.updateConfig(req.body);
    return ApiResponse.success(res, data, 'Expertise configuration updated');
  };

  listAdminBeauticians = async (req, res) => {
    const { page, limit, search } = req.query;
    const data = await this.expertiseService.listBeauticians({ page, limit, search });
    return ApiResponse.success(res, data);
  };

  updateAdminBeautician = async (req, res) => {
    const { userId } = req.params;
    const data = await this.expertiseService.updateBeautician(userId, req.body);
    return ApiResponse.success(res, data, 'Beautician expertise updated');
  };
}
