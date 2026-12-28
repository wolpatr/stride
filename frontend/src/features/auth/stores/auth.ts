import { ref, watch } from 'vue'
import { defineStore } from 'pinia'

import type { AuthTokenResponse } from '@/types'
import type { LoginResponse, User } from '@/features/auth/types'

import { useTelemetry } from '@/composables/useTelemetry'
import { useRealtime } from '@/composables/useRealtime'
import { isOnlineNow } from '@/composables/useOnline'
import { getLocaleForBackendLanguage, loadLocaleMessages, setI18nLocale } from '@/i18n'
import { broadcastSessionEnded } from '@/lib/sessionChannel'
import { clearUserScopedStorage } from '@/lib/storage'
import {
  activateOfflineScope,
  clearOfflineUserData,
  currentServerKey,
  readOfflineUser,
} from '@/features/activities/offline/activityOfflineCache'
import { queryClient } from '@/plugins/vueQuery'
import {
  clearAuthTokens,
  isWebTokenAnswer,
  setAuthTokens,
  UnsupportedTokenAnswerError,
} from '@/services/authTokens'
import { HttpError } from '@/services/http'
import { exchangeSessionForTokens } from '@/services/identityProviders'
import { setOfflineSessionActive } from '@/services/offlineSession'
import { queryKeys } from '@/services/queryKeys'
import { emitSessionExpired } from '@/services/sessionExpiry'
import { fetchCurrentUser } from '@/features/auth/services/profile'
import {
  changePasswordAtLogin,
  loginWithPassword,
  logoutSession,
  refreshSession,
  verifyMfaLogin,
} from '@/features/auth/services/session'

export interface AuthCompletedResult {
  status: 'authenticated'
  user: User
}

export interface MfaRequiredResult {
  status: 'mfa-required'
  /** Names this login; the MFA step must send it back. */
  challenge: string
}

export interface PasswordChangeRequiredResult {
  status: 'password-change-required'
  /** Names this login; the password-change step must send it back. */
  challenge: string
}

/** The server asked for a step this client does not know, so the sign-in cannot continue. */
export interface UnsupportedStepResult {
  status: 'unsupported-step'
}

export type LoginResult =
  AuthCompletedResult | MfaRequiredResult | PasswordChangeRequiredResult | UnsupportedStepResult

type LoginMethod = 'password' | 'mfa' | 'password_change' | 'sso'

/**
 * Checks whether the server refused the session itself (HTTP 401 or 403), as opposed to a
 * network error, a timeout, a 429 or a 5xx, which say nothing about whether the session is valid.
 *
 * @param error - The caught error.
 * @returns Whether the server ruled the session invalid.
 */
function isSessionRefused(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 401 || error.status === 403)
}

/**
 * Whether a failure is a network/timeout error rather than a server answer, so
 * the offline cache may stand in for the unreachable server.
 *
 * @param error - The caught failure.
 * @returns Whether it is a transport failure.
 */
function isNetworkUnavailableError(error: unknown): boolean {
  if (error instanceof HttpError) {
    return false
  }
  if (error instanceof DOMException) {
    return error.name === 'TimeoutError' || error.name === 'NetworkError'
  }
  return error instanceof TypeError
}

/**
 * Accepts only an absolute `https:` URL, so a malformed or non-TLS value from
 * the server never becomes a navigation target.
 *
 * @param url - Candidate URL, or `null`.
 * @returns The URL when it is `https:`, otherwise `null`.
 */
function httpsUrlOrNull(url: string | null): string | null {
  if (!url) {
    return null
  }
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

let restorePromise: Promise<void> | null = null

/**
 * Applies the authenticated user's preferred backend language when the app supports it.
 *
 * @param nextUser - Hydrated authenticated user.
 */
async function applyPreferredLocale(nextUser: User): Promise<void> {
  const locale = getLocaleForBackendLanguage(nextUser.preferredLanguage)
  if (!locale) {
    return
  }
  await loadLocaleMessages(locale)
  setI18nLocale(locale)
}

/**
 * Authentication *session authority* for the app shell. The store owns only
 * client-side session state (`isAuthenticated`, `sessionId`, `isReady`) plus
 * the credential lifecycle (login, refresh, logout). The authenticated user's
 * profile is **server state**: it is seeded into the TanStack Query cache here
 * and read everywhere through {@link useCurrentUser}, so Pinia is never a
 * server cache and there is a single source of truth for the user.
 */
export const useAuthStore = defineStore('auth', () => {
  const sessionId = ref<string | null>(null)
  const isReady = ref(false)
  const isAuthenticated = ref(false)
  /** Set when the page-load restore failed for a reason other than a refused session. */
  const restoreFailed = ref(false)
  /** Set while the server requires MFA of this account and it has none: the app shows only the enrolment page. */
  const mfaEnrolmentRequired = ref(false)
  /** Set when the app booted offline from a cached profile, so writes stay disabled. */
  const isOfflineSession = ref(false)
  let reconnectPromise: Promise<boolean> | null = null
  setOfflineSessionActive(false)
  watch(isOfflineSession, setOfflineSessionActive, { flush: 'sync' })

  /**
   * Enters the read-only offline session for a cached profile after the server
   * could not be reached. No token is stored: data comes from the local cache.
   *
   * @param user - The cached profile of the last signed-in user.
   */
  function enterOfflineSession(user: User): void {
    clearAuthTokens()
    sessionId.value = null
    restoreFailed.value = false
    isOfflineSession.value = true
    isAuthenticated.value = true
    queryClient.setQueryData(queryKeys.currentUser(), user)
    isReady.value = true
  }

  /**
   * Completes a token response by storing tokens and hydrating the profile.
   * The resolved profile is written to the Query cache (the canonical read
   * path) rather than held on the store.
   *
   * @param response - Token response from login, MFA, or refresh.
   * @returns Authenticated result containing the current user.
   */
  async function completeTokenLogin(response: AuthTokenResponse): Promise<AuthCompletedResult> {
    const wasOfflineSession = isOfflineSession.value
    setAuthTokens(response.access_token)
    sessionId.value = response.session_id
    let nextUser: User
    try {
      nextUser = await fetchCurrentUser(undefined, { allowOfflineSession: true })
    } catch (error) {
      if (
        isOfflineSession.value &&
        !isSessionRefused(error) &&
        !(error instanceof UnsupportedTokenAnswerError)
      ) {
        clearAuthTokens()
        sessionId.value = null
        throw error
      }
      if (isSessionRefused(error) || error instanceof UnsupportedTokenAnswerError) {
        endRefusedSession()
      } else {
        // The tokens are valid but the profile fetch failed. Never leave tokens
        // in memory with no resolved user — reset to a clean logged-out state so
        // the UI doesn't get stuck half-authenticated.
        clearLocalSession()
      }
      throw error
    }
    // Seed the Query cache so useCurrentUser() resolves without a redundant
    // fetch; the store stays out of the server-state business beyond this.
    queryClient.setQueryData(queryKeys.currentUser(), nextUser)
    isAuthenticated.value = true
    isOfflineSession.value = false
    restoreFailed.value = false
    await activateOfflineScope(currentServerKey(), nextUser)
    await applyPreferredLocale(nextUser)
    isReady.value = true
    // Open the realtime channel now that a session is established.
    useRealtime().connect()
    if (wasOfflineSession) {
      await queryClient.invalidateQueries()
    }
    return { status: 'authenticated', user: nextUser }
  }

  /**
   * Continues a sign-in from the answer of the server, by its `next_step`. An
   * unknown step (a newer server) ends the attempt without touching the
   * session, so a later step can be added without breaking this client.
   *
   * @param response - Answer of the login, MFA, password-change or SSO token-exchange request.
   * @param method - The step that produced the answer, for telemetry.
   * @returns Authenticated result, or the next step to show.
   */
  async function continueLogin(response: LoginResponse, method: LoginMethod): Promise<LoginResult> {
    switch (response.next_step) {
      case 'mfa':
        return { status: 'mfa-required', challenge: response.mfa_challenge }
      case 'password_change':
        return {
          status: 'password-change-required',
          challenge: response.password_change_challenge,
        }
      case 'tokens': {
        if (!isWebTokenAnswer(response)) {
          return { status: 'unsupported-step' }
        }
        const result = await completeTokenLogin(response)
        useTelemetry().trackEvent('login_succeeded', { method })
        return result
      }
      default:
        return { status: 'unsupported-step' }
    }
  }

  /**
   * Authenticates with username/password.
   *
   * @param username - Username supplied by the user.
   * @param password - Password supplied by the user.
   * @returns Login result, including the MFA or password-change step when one is needed.
   * @throws {HttpError} When credentials are invalid or auth is unavailable.
   */
  async function login(username: string, password: string): Promise<LoginResult> {
    return continueLogin(await loginWithPassword(username, password), 'password')
  }

  /**
   * Completes a pending MFA login.
   *
   * @param challenge - The challenge the password step or the SSO token exchange returned.
   * @param mfaCode - TOTP or backup code.
   * @returns Authenticated result, or the password-change step when the account needs one.
   * @throws {HttpError} 400 when the MFA code is wrong and the challenge is still live; 401
   * (`session-ended`) when the challenge is unknown, expired, ended after three wrong codes, presented
   * from another network or client type, or its SSO session expired or was used, so the sign-in
   * starts again.
   */
  async function verifyMfa(challenge: string, mfaCode: string): Promise<LoginResult> {
    return continueLogin(
      await verifyMfaLogin({ mfa_challenge: challenge, mfa_code: mfaCode }),
      'mfa',
    )
  }

  /**
   * Continues an identity-provider sign-in by exchanging its session with the PKCE verifier stored
   * before the provider redirect.
   *
   * @param sessionId - Session the provider callback created.
   * @param codeVerifier - The stored PKCE verifier.
   * @returns Authenticated result, or the MFA step when the account has MFA enabled.
   * @throws {HttpError} When the exchange is refused.
   */
  async function exchangeSsoSession(sessionId: string, codeVerifier: string): Promise<LoginResult> {
    return continueLogin(await exchangeSessionForTokens(sessionId, codeVerifier), 'sso')
  }

  /**
   * Chooses the new password an administrator-set password requires and completes the sign-in.
   *
   * @param challenge - The challenge the earlier step returned.
   * @param password - The new password.
   * @returns Authenticated result.
   * @throws {HttpError} 401 when the challenge is unknown or expired; 422 when the password is refused.
   */
  async function changePassword(challenge: string, password: string): Promise<LoginResult> {
    return continueLogin(
      await changePasswordAtLogin({ password_change_challenge: challenge, password }),
      'password_change',
    )
  }

  /**
   * Restores a session after page reload using the HTTP-only refresh cookie. Only the server
   * refusing the session (401 or 403) ends it; any other failure leaves the session as it is
   * and sets {@link restoreFailed}, so the user is offered a retry instead of being signed out.
   */
  async function restoreSession(): Promise<void> {
    if (isReady.value) {
      return
    }

    restorePromise ??= (async () => {
      if (!isOnlineNow()) {
        const cachedUser = await readOfflineUser(currentServerKey())
        if (cachedUser) {
          enterOfflineSession(cachedUser)
          return
        }
      }
      try {
        const response = await refreshSession()
        if (!isWebTokenAnswer(response)) {
          throw new UnsupportedTokenAnswerError()
        }
        await completeTokenLogin(response)
      } catch (error: unknown) {
        if (isSessionRefused(error) || error instanceof UnsupportedTokenAnswerError) {
          clearLocalSession()
          void clearOfflineUserData()
          return
        }
        if (isNetworkUnavailableError(error)) {
          const cachedUser = await readOfflineUser(currentServerKey())
          if (cachedUser) {
            enterOfflineSession(cachedUser)
            return
          }
        }
        restoreFailed.value = true
        useTelemetry().captureError(error, { scope: 'restoreSession' })
      }
    })().finally(() => {
      isReady.value = true
      restorePromise = null
    })

    await restorePromise
  }

  /**
   * Re-establishes the real session from a read-only offline session using the
   * HTTP-only refresh cookie. A refused session clears the local session; a
   * transport failure leaves the offline session in place so it can be retried.
   *
   * @returns Whether the real session was restored.
   */
  async function reconnectOfflineSession(): Promise<boolean> {
    if (!isOfflineSession.value) {
      return false
    }
    reconnectPromise ??= (async () => {
      try {
        const response = await refreshSession()
        if (!isWebTokenAnswer(response)) {
          throw new UnsupportedTokenAnswerError()
        }
        await completeTokenLogin(response)
        return true
      } catch (error: unknown) {
        if (
          isOfflineSession.value &&
          (isSessionRefused(error) || error instanceof UnsupportedTokenAnswerError)
        ) {
          endRefusedSession()
        }
        return false
      }
    })().finally(() => {
      reconnectPromise = null
    })
    return reconnectPromise
  }

  /**
   * Ends a refused session through the shared expiry flow, telling other tabs
   * and letting the app redirect protected routes to login.
   */
  function endRefusedSession(): void {
    if (expireSession()) {
      emitSessionExpired(true)
    }
  }

  /**
   * Clears local auth state without contacting the backend. Clearing the Query
   * cache also drops the cached user profile, keeping a single source of truth.
   * The offline cache is cleared separately by the paths that end a session.
   */
  function clearLocalSession(): void {
    isAuthenticated.value = false
    isOfflineSession.value = false
    mfaEnrolmentRequired.value = false
    sessionId.value = null
    clearAuthTokens()
    clearUserScopedStorage()
    useRealtime().disconnect()
    queryClient.clear()
  }

  /** Records that the server requires MFA of this account, so navigation is limited to the enrolment page. */
  function requireMfaEnrolment(): void {
    mfaEnrolmentRequired.value = true
  }

  /** Records that the account has MFA now, so the whole app is open to it again. */
  function completeMfaEnrolment(): void {
    mfaEnrolmentRequired.value = false
  }

  /**
   * Handles a terminal session expiry signalled by the HTTP layer (a
   * mid-session token refresh that failed). Clears local auth state and
   * reports whether a user had been authenticated, so the caller can decide
   * whether to redirect to the login screen.
   *
   * @returns Whether a user session was active when it expired.
   */
  function handleSessionExpired(): boolean {
    const wasAuthenticated = isAuthenticated.value
    clearLocalSession()
    void clearOfflineUserData()
    isReady.value = true
    return wasAuthenticated
  }

  /**
   * Handles a session that expired in this tab: drops it here and tells the other tabs.
   *
   * @returns Whether a user session was active when it expired.
   */
  function expireSession(): boolean {
    const wasAuthenticated = handleSessionExpired()
    if (wasAuthenticated) {
      broadcastSessionEnded()
    }
    return wasAuthenticated
  }

  /**
   * Logs out from the backend, clears local auth state and tells the other tabs.
   *
   * The server answers a logout with a dead refresh token like any other, so every answer that
   * reaches here has ended the session. Any failure (network error, 403, 429, 5xx) leaves the
   * server session alive, and its HTTP-only refresh cookie would restore it on the next page
   * load, so the local session is kept and the error is thrown for the caller to report.
   *
   * @returns The identity provider's end-session URL when the session signed in
   *   through a provider and the URL is `https:`, otherwise `null`.
   * @throws {unknown} The logout failure when the server may still hold the session.
   */
  async function logout(): Promise<string | null> {
    let idpLogoutUrl: string | null
    try {
      idpLogoutUrl = httpsUrlOrNull((await logoutSession()).idp_logout_url)
    } catch (error) {
      if ((isOfflineSession.value || !isOnlineNow()) && isNetworkUnavailableError(error)) {
        clearLocalSession()
        await clearOfflineUserData()
        isReady.value = true
        broadcastSessionEnded()
        return null
      }
      useTelemetry().captureError(error, { scope: 'logout' })
      throw error
    }
    clearLocalSession()
    await clearOfflineUserData()
    isReady.value = true
    broadcastSessionEnded()
    useTelemetry().trackEvent('logout')
    return idpLogoutUrl
  }

  return {
    sessionId,
    isReady,
    isAuthenticated,
    isOfflineSession,
    restoreFailed,
    mfaEnrolmentRequired,
    requireMfaEnrolment,
    completeMfaEnrolment,
    completeTokenLogin,
    login,
    verifyMfa,
    exchangeSsoSession,
    changePassword,
    restoreSession,
    reconnectOfflineSession,
    handleSessionExpired,
    expireSession,
    clearLocalSession,
    logout,
  }
})
