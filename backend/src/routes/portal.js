const router      = require('express').Router();
const portalCtrl  = require('../controllers/portalController');
const authMw      = require('../middleware/auth');

// Course files open in the phone's browser, which can't send the app's login
// header — the signed link is the authorisation, so this route comes before authMw.
router.get('/files/:link', portalCtrl.materialFile);

// All other portal-link actions are for the logged-in app user.
router.use(authMw);

router.get('/status',      portalCtrl.status);
router.post('/connect',    portalCtrl.connect);
router.post('/disconnect', portalCtrl.disconnect);
router.post('/sync',       portalCtrl.sync);
router.post('/sync-assignments', portalCtrl.syncAssignments);

router.get('/courses',                 portalCtrl.courses);
router.get('/courses/:code/materials', portalCtrl.courseMaterials);

module.exports = router;
