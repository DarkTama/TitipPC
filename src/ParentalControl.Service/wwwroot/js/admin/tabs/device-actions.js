// Revoking a linked phone (or a child's chat session on the PC). One function, used by Settings
// ("HP yang terhubung") and by the phone line on Beranda, so the confirm text and the endpoint stay the same.
import { t } from '/assets/js/i18n.js';
import { api } from '/assets/js/admin/api.js';
import { confirmSheet, runAction, isBusy } from '/assets/js/admin/ui.js';

export const REVOKE_PATH = '/api/admin/devices/revoke';

// Runs one device action (approve or revoke) with the shared busy key, failure toast and done toast.
export async function deviceAction(path, device, doneKey) {
  return runAction({
    key: `device:${device.id}`, failMessage: t('admin.vps.action_failed'), doneMessage: t(doneKey),
    run: () => api(path, { body: { id: device.id } })
  });
}

// device: { id, name, kind, childName }. Asks first; true when the device was revoked.
export async function revokeDevice(device) {
  const pc = device.kind === 'pc';
  const child = device.childName || t('admin.devices.unknown_child');
  const confirmed = await confirmSheet({
    title: pc ? t('admin.devices.pc_revoke_title', { child }) : t('admin.devices.revoke_title', { device: device.name }),
    body: pc ? t('admin.devices.pc_revoke_body') : t('admin.devices.revoke_body', { child }),
    confirmLabel: pc ? t('admin.devices.pc_revoke') : t('admin.devices.revoke'), danger: true, needsPc: true
  });
  if (!confirmed || isBusy(`device:${device.id}`)) return false;
  return deviceAction(REVOKE_PATH, device, pc ? 'admin.devices.pc_revoked' : 'admin.devices.revoked');
}
