import { ApiResponse, HttpStatus } from '@getready/errors';
import { defaultStorageService } from '@getready/storage';

// Banner media kind from the uploaded MIME type (apps autoplay videos muted).
const mediaTypeOf = (mime = '') => (mime.startsWith('video/') ? 'video' : mime === 'image/gif' ? 'gif' : 'image');
import { BANNER_PLACEMENTS } from '../models/banner.model.js';

export class BannerController {
  constructor(bannerService, storageService = defaultStorageService) {
    this.bannerService = bannerService;
    this.storageService = storageService;
  }

  listActive = async (req, res) => {
    // /home/banners is mounted without the validator, so an unknown placement falls back here.
    const requested = String(req.query?.placement || '').toUpperCase();
    const placement = BANNER_PLACEMENTS.includes(requested) ? requested : 'HOME';
    const banners = await this.bannerService.getHomeBanners(placement);
    return ApiResponse.success(res, banners, 'Active banners retrieved successfully');
  };

  list = async (req, res) => {
    const { limit = 20, page = 1, isActive, placement } = req.query;
    const skip = (Number(page) - 1) * Number(limit);
    const parsedActive = isActive === undefined ? undefined : String(isActive) === 'true';

    const result = await this.bannerService.list({
      limit: Number(limit),
      skip,
      isActive: parsedActive,
      placement,
    });

    return ApiResponse.success(res, result.banners, 'Banners retrieved successfully', HttpStatus.OK, {
      total: result.total,
      page: Number(page),
      limit: Number(limit),
    });
  };

  getById = async (req, res) => {
    const { id } = req.params;
    const banner = await this.bannerService.getById(id);
    return ApiResponse.success(res, banner, 'Banner retrieved successfully');
  };

  create = async (req, res) => {
    const data = { ...req.body };
    if (req.file) {
      const uploadResult = await this.storageService.upload(req.file, 'banners', true);
      if (uploadResult && uploadResult.url) {
        data.imageUrl = uploadResult.url;
        data.mediaType = mediaTypeOf(req.file.mimetype);
      }
    }
    const banner = await this.bannerService.create(data);
    return ApiResponse.success(res, banner, 'Banner created successfully', HttpStatus.CREATED);
  };

  update = async (req, res) => {
    const { id } = req.params;
    const data = { ...req.body };
    if (req.file) {
      const uploadResult = await this.storageService.upload(req.file, 'banners', true);
      if (uploadResult && uploadResult.url) {
        data.imageUrl = uploadResult.url;
        data.mediaType = mediaTypeOf(req.file.mimetype);
      }
    }
    const banner = await this.bannerService.update(id, data);
    return ApiResponse.success(res, banner, 'Banner updated successfully');
  };

  remove = async (req, res) => {
    const { id } = req.params;
    await this.bannerService.remove(id);
    return ApiResponse.success(res, null, 'Banner deleted successfully');
  };

  getAdminStats = async (req, res) => {
    const stats = await this.bannerService.getAdminStats(req.query);
    return ApiResponse.success(res, stats, 'Banner stats retrieved successfully');
  };
}
