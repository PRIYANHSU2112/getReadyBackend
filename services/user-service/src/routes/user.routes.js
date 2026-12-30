import { Router } from 'express';
import multer from 'multer';
import { validate } from '@getready/validation';
import { userValidator } from '../validators/user.validation.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export function createUserRoutes(controller, expertiseController) {
  const router = Router();

  // Internal APIs for Auth Service & inter-service calls
  router.post('/internal/auth-lookup-email', controller.internalAuthLookupEmail);
  router.post('/internal/auth-lookup-phone', controller.internalAuthLookupPhone);
  router.post('/internal/find-or-create-mobile', controller.internalFindOrCreateMobile);
  router.patch('/internal/:id/last-login', controller.internalUpdateLastLogin);
  router.patch('/internal/set-password-by-email', controller.internalSetPasswordByEmail);
  router.post('/internal/referral-reward/claim', controller.internalClaimReferralReward);
  router.post('/internal/referral-reward/credited', controller.internalReferralRewardCredited);
  router.post('/internal/ban-account', controller.internalBanAccount);

  // Self routes
  router.get('/me', controller.getMe);
  router.get('/me/referrals', controller.myReferrals);
  router.get('/me/referrals/stats', controller.myReferralStats);
  if (expertiseController) {
    router.get('/me/expertise', expertiseController.getMyExpertise);
  }
  router.patch('/me', upload.single('profileImage'), validate(userValidator, 'updateUser'), controller.updateMe);

  // Admin / General User routes
  router.get('/admin/stats', controller.getAdminStats);
  if (expertiseController) {
    router.get('/admin/expertise/config', expertiseController.getAdminConfig);
    router.put('/admin/expertise/config', expertiseController.updateAdminConfig);
    router.get('/admin/expertise/beauticians', expertiseController.listAdminBeauticians);
    router.patch('/admin/expertise/beauticians/:userId', expertiseController.updateAdminBeautician);
  }
  router.get('/', controller.list);
  router.post('/', validate(userValidator, 'createUser'), controller.create);
  router.get('/:id', controller.getById);
  router.patch('/:id', upload.single('profileImage'), validate(userValidator, 'updateUser'), controller.update);
  router.delete('/:id', controller.remove);

  return router;
}
