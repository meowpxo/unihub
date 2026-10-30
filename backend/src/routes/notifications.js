const router    = require('express').Router();
const notifCtrl = require('../controllers/notificationsController');
const authMw    = require('../middleware/auth');

// Called by the mock portal (server to server) — authorised by a shared secret,
// not an app login, so it comes before authMw.
router.post('/portal-webhook', notifCtrl.portalWebhook);

router.use(authMw);

router.post('/push-token',       notifCtrl.registerToken);
router.delete('/push-token',     notifCtrl.removeToken);
router.get('/unseen-materials',  notifCtrl.unseenMaterials);

module.exports = router;
