/** The microphones to choose from; empty until one was allowed, as browsers hide their names before. */
export async function listMicrophones(): Promise<{ id: string; name: string }[]> {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? []
  return devices
    .filter((device) => device.kind === 'audioinput' && device.deviceId !== '' && device.label !== '' && device.deviceId !== 'default')
    .map((device) => ({ id: device.deviceId, name: device.label }))
}
