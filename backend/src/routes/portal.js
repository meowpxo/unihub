const router      = require('express').Router();
const portalCtrl  = require('../controllers/portalController');
const authMw      = require('../middleware/auth');
const multer      = require('multer');

// Course files open in the phone's browser, which can't send the app's login
// header — the signed link is the authorisation, so this route comes before authMw.
router.get('/files/:link', portalCtrl.materialFile);
router.get('/submission-files/:link', portalCtrl.submissionFile);

// Assignment files are held in memory and forwarded straight to the portal
// (the portal checks the file type; 20 MB matches its limit).
const submissionUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } }).single('file');
const receiveSubmission = (req, res, next) => submissionUpload(req, res, (err) => {
  if (!err) return next();
  const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 20 MB)' : 'Could not read the file';
  return res.status(400).json({ success: false, message });
});

// All other portal-link actions are for the logged-in app user.
router.use(authMw);

router.get('/status',      portalCtrl.status);
router.post('/connect',    portalCtrl.connect);
router.post('/disconnect', portalCtrl.disconnect);
router.post('/sync',       portalCtrl.sync);
router.post('/sync-assignments', portalCtrl.syncAssignments);

router.get('/courses',                 portalCtrl.courses);
router.get('/courses/:code/materials', portalCtrl.courseMaterials);

router.get('/submissions',                       portalCtrl.listSubmissions);
router.post('/assignments/:id/submission',       receiveSubmission, portalCtrl.submit);
router.delete('/assignments/:id/submission',     portalCtrl.unsubmit);

module.exports = router;
