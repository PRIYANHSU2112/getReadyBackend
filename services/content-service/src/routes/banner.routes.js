import { Router } from 'express';
import multer from 'multer';
import { validate } from '@getready/validation';
import { bannerValidator } from '../validators/banner.validation.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB (video banners)
  fileFilter: (req, file, cb) => {
    if (/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(file.mimetype)) return cb(null, true);
    const err = new Error('Banner must be a JPEG/PNG/WEBP/GIF image or an MP4/WEBM/MOV video.');
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    return cb(err);
  },
});

export function createBannerRoutes(bannerController) {
  const router = Router();

  router.get('/admin/stats', bannerController.getAdminStats);
  router.get('/active', validate(bannerValidator.activeBannersQuery, 'query'), bannerController.listActive);
  router.get('/', validate(bannerValidator.listBannersQuery, 'query'), bannerController.list);
  router.post('/', upload.single('file'), validate(bannerValidator.createBanner), bannerController.create);
  router.get('/:id', validate(bannerValidator.bannerIdParams, 'params'), bannerController.getById);
  router.patch('/:id', validate(bannerValidator.bannerIdParams, 'params'), upload.single('file'), validate(bannerValidator.updateBanner), bannerController.update);
  router.delete('/:id', validate(bannerValidator.bannerIdParams, 'params'), bannerController.remove);

  return router;
}
