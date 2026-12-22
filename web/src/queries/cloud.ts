import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  APPROVE_ELSEWHERE,
  DEVICE_NOT_IN_ACCOUNT,
  REMOVE_ELSEWHERE,
  cloudApproveBegin,
  cloudApproveConfirm,
  cloudApproveReject,
  cloudConfirmRecovery,
  cloudErrorCode,
  cloudJoin,
  cloudLogin,
  cloudLoginCancel,
  cloudLogout,
  cloudMakeApprover,
  cloudPickNumber,
  cloudRecover,
  cloudRecoveredAck,
  cloudRemoveDevice,
  getCloudDevices,
  getCloudPending,
  getCloudStatus,
  type CloudStatus,
  type Roles,
} from '@/api/cloud'
import { approvalProof, canApproveHere } from '@/lib/approval-proof'
import { cloudPollInterval } from './cloud-light'
import { queryKeys } from './keys'

export { cloudPollInterval } from './cloud-light'
/**
 * How often a signer asks for pending requests (the desktop notifies on a
 * new one). This asks the computer's own server, which keeps the list and
 * asks the cloud only when it has a reason to.
 */
export const CLOUD_PENDING_POLL_MS = 5000
/** The same after a failed ask: another computer's server refuses, or the cloud was not reached. */
const CLOUD_PENDING_RETRY_MS = 30_000

export function useCloudStatusQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.cloud.status(),
    queryFn: getCloudStatus,
    enabled,
    refetchInterval: (query) => cloudPollInterval(query.state.data),
  })
}

/** The account's devices; this computer's own routes, so only while it is connected. */
export function useCloudDevicesQuery(enabled: boolean) {
  return useQuery({ queryKey: queryKeys.cloud.devices(), queryFn: getCloudDevices, enabled, staleTime: 0 })
}

/**
 * Requests to join, for a signer. Polled every 5 s while enabled and the
 * window is visible (the client does not run a timer for a hidden page), and
 * read again at once when it is shown.
 */
export function useCloudPendingQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.cloud.pending(),
    queryFn: getCloudPending,
    enabled,
    staleTime: 0,
    refetchInterval: (query) => (query.state.status === 'error' ? CLOUD_PENDING_RETRY_MS : CLOUD_PENDING_POLL_MS),
    retry: false,
  })
}

function useCloudMutation<V = void>(mutationFn: (variables: V) => Promise<CloudStatus>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.cloud.status(), data)
      void queryClient.invalidateQueries({ queryKey: queryKeys.cloud.devices() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.cloud.pending() })
    },
  })
}

export const useCloudLoginMutation = () => useCloudMutation((roles: Roles) => cloudLogin(roles))
export const useCloudJoinMutation = () =>
  useCloudMutation(({ link, roles }: { link: string; roles: Roles }) => cloudJoin(link, roles))
export const useCloudCancelMutation = () => useCloudMutation(cloudLoginCancel)
export const useCloudPickNumber = () => useCloudMutation((number: string) => cloudPickNumber(number))
export const useCloudLogoutMutation = () => useCloudMutation(cloudLogout)
export const useCloudConfirmRecovery = () =>
  useCloudMutation(({ first, second }: { first: string; second: string }) => cloudConfirmRecovery(first, second))
/** Removes a device once the person confirms in the desktop app (see `useCloudApproveConfirm`). */
export const useCloudRemoveDevice = () =>
  useCloudMutation(async (deviceId: string) => {
    if (!canApproveHere()) throw new Error(REMOVE_ELSEWHERE)
    const proof = await approvalProof({ action: 'remove', id: deviceId }, 'remove a device from your account')
    if (!proof) throw new Error('Not confirmed. Nothing was removed.')
    return cloudRemoveDevice(deviceId, proof)
  })

/** Recovers the account with its recovery code (then a browser sign-in). */
export const useCloudRecover = () =>
  useCloudMutation(({ code, roles }: { code: string; roles: Roles }) => cloudRecover(code, roles))
export const useCloudRecoveredAck = () => useCloudMutation(cloudRecoveredAck)
/** Lets another device approve too, once the person confirms in the desktop app. */
export const useCloudMakeApprover = () => {
  const queryClient = useQueryClient()
  return useCloudMutation(async (deviceId: string) => {
    if (!canApproveHere()) throw new Error(APPROVE_ELSEWHERE)
    const proof = await approvalProof({ action: 'promote', id: deviceId }, 'let a device approve others in your account')
    if (!proof) throw new Error('Not confirmed. Nothing was changed.')
    try {
      return await cloudMakeApprover(deviceId, proof)
    } catch (error) {
      // The device left: the list still showing it is stale.
      if (cloudErrorCode(error) === DEVICE_NOT_IN_ACCOUNT) void queryClient.invalidateQueries({ queryKey: queryKeys.cloud.devices() })
      throw error
    }
  })
}

export const useCloudApproveBegin = () => useMutation({ mutationFn: (enrollmentId: string) => cloudApproveBegin(enrollmentId) })

/**
 * Adds the device after the person at this computer confirms in the
 * desktop app: Touch ID or the login password where the Mac has one, the
 * click itself elsewhere. The app then gives the proof the server needs for
 * exactly this request; a plain browser has none and says where to approve.
 */
export const useCloudApproveConfirm = () =>
  useCloudMutation(async ({ enrollmentId, approver, roles }: { enrollmentId: string; approver: boolean; roles: Roles }) => {
    if (!canApproveHere()) throw new Error(APPROVE_ELSEWHERE)
    const request = { action: 'approve' as const, id: enrollmentId, signer: approver, ...roles }
    const proof = await approvalProof(request, 'add a device to your account')
    if (!proof) throw new Error('Not confirmed. Nothing was added.')
    return cloudApproveConfirm(enrollmentId, approver, roles, proof)
  })

export const useCloudApproveReject = () => useCloudMutation((enrollmentId: string) => cloudApproveReject(enrollmentId))
