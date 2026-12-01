/**
 * "This iPhone can't add devices." with its next step: the devices of the
 * account that can, by name, or the recovery code when none is left.
 */
import { useAppStatusWithNames } from '@/lib/account-computers'
import { deviceTitles } from '@/lib/app-backend'
import { CANT_ADD_DEVICES, cantAddNextStep } from '@/components/settings/pages/remote-copy'
import { usePhoneCloudDevices, usePhoneCloudStatus } from '@/queries/phone-cloud'

export function useCantAddMessage(): string {
  const connected = usePhoneCloudStatus().data?.state === 'connected'
  const devices = usePhoneCloudDevices(connected).data
  const names = useAppStatusWithNames()?.computer_names
  const approvers = (devices ?? []).filter((device) => device.signer && !device.me)
  const titles = deviceTitles(approvers, names)
  // While the list loads, the sentence alone.
  if (!devices) return CANT_ADD_DEVICES
  return `${CANT_ADD_DEVICES} ${cantAddNextStep(approvers.map((device) => titles.get(device.device_id) ?? device.fingerprint))}`
}
