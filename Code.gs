// Google Drive sync for Rent Manager Pro. Paste into a new project at script.google.com, then
// Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone.
// The records are kept in one private file in your Drive. Anyone with the /exec link can read and change them.
const FILE_NAME = 'RentManagerPro_Data.json';

function dataFile_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('fileId');
  if (id) return DriveApp.getFileById(id);
  const found = DriveApp.getFilesByName(FILE_NAME);
  const file = found.hasNext() ? found.next() : DriveApp.createFile(FILE_NAME, '{"tenants":[],"payments":[],"deleted":{}}', 'application/json');
  props.setProperty('fileId', file.getId());
  return file;
}
function reply_(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}
function doGet() {
  return reply_(dataFile_().getBlob().getDataAsString('UTF-8') || '{}');
}
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const body = JSON.parse(e.postData.contents);
    if (!Array.isArray(body.tenants) || !Array.isArray(body.payments)) throw new Error('Unexpected data');
    dataFile_().setContent(JSON.stringify(body));
    return reply_('{"ok":true}');
  } finally {
    lock.releaseLock();
  }
}
