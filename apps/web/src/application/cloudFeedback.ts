import type { CloudNotebookError, CloudNotebookRole } from './cloudNotebooksClient';
import type { CloudSharingError } from './cloudSharingClient';

export type CloudFeedbackTone = 'success' | 'info' | 'warning' | 'error';

export type CloudFeedbackCategory =
  | 'success'
  | 'info'
  | 'validation'
  | 'network'
  | 'rate_limited'
  | 'unauthenticated'
  | 'forbidden'
  | 'conflict'
  | 'unavailable_notebook'
  | 'invalid_invitation';

export interface CloudFeedback {
  readonly tone: CloudFeedbackTone;
  readonly category: CloudFeedbackCategory;
  readonly message: string;
  readonly retryable: boolean;
  readonly liveRegion: 'alert' | 'status';
}

/**
 * Anti-enumeration user-facing notice when a previously accessible cloud notebook
 * returns HTTP 404. Intentionally never reveals whether the notebook was deleted,
 * access was revoked, or the ID never existed.
 */
export const UNAVAILABLE_NOTEBOOK_FEEDBACK_MESSAGE =
  'This notebook is no longer available to your account. The cloud list has been refreshed.';

function normalizeTitleForComparison(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

export function createSuccessFeedback(message: string): CloudFeedback {
  return Object.freeze({
    tone: 'success',
    category: 'success',
    message,
    retryable: false,
    liveRegion: 'status',
  });
}

export function createInfoFeedback(message: string): CloudFeedback {
  return Object.freeze({
    tone: 'info',
    category: 'info',
    message,
    retryable: false,
    liveRegion: 'status',
  });
}

export function createUnavailableNotebookFeedback(): CloudFeedback {
  return Object.freeze({
    tone: 'info',
    category: 'unavailable_notebook',
    message: UNAVAILABLE_NOTEBOOK_FEEDBACK_MESSAGE,
    retryable: false,
    liveRegion: 'status',
  });
}

export function formatCreateNotebookSuccessFeedback(
  requestedTitle: string,
  allocatedTitle: string,
  created: boolean,
): CloudFeedback {
  if (!created) {
    return createSuccessFeedback(
      `Recovered "${allocatedTitle}" without creating a duplicate.`,
    );
  }
  const normalizedRequested = normalizeTitleForComparison(requestedTitle);
  if (normalizedRequested && allocatedTitle !== normalizedRequested) {
    return createSuccessFeedback(
      `Created "${allocatedTitle}" (a cloud notebook named "${normalizedRequested}" already existed).`,
    );
  }
  return createSuccessFeedback(`Created "${allocatedTitle}".`);
}

export function formatRenameNotebookSuccessFeedback(
  requestedTitle: string,
  allocatedTitle: string,
): CloudFeedback {
  const normalizedRequested = normalizeTitleForComparison(requestedTitle);
  if (normalizedRequested && allocatedTitle !== normalizedRequested) {
    return createSuccessFeedback(
      `Renamed to "${allocatedTitle}" (another cloud notebook already used "${normalizedRequested}").`,
    );
  }
  return createSuccessFeedback(`Renamed to "${allocatedTitle}".`);
}

export function formatInviteAcceptedFeedback(
  notebookTitle: string,
  role: CloudNotebookRole,
): CloudFeedback {
  return createSuccessFeedback(`Joined "${notebookTitle}" as ${role}.`);
}

export function formatRateLimitedMessage(retryAfterSeconds: number | null): string {
  if (retryAfterSeconds !== null && retryAfterSeconds > 0) {
    return `Too many cloud requests right now. Wait ${retryAfterSeconds} seconds and try again.`;
  }
  return 'Too many cloud requests right now. Please wait a moment and try again.';
}

export function formatNotebookErrorFeedback(error: CloudNotebookError): CloudFeedback {
  switch (error.kind) {
    case 'unauthenticated':
      return Object.freeze({
        tone: 'error',
        category: 'unauthenticated',
        message: 'Your cloud session expired. Sign in with Google again to continue.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'forbidden':
      return Object.freeze({
        tone: 'error',
        category: 'forbidden',
        message: error.message || 'Only the cloud notebook owner can make this change.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'not_found':
      return createUnavailableNotebookFeedback();
    case 'validation':
      return Object.freeze({
        tone: 'error',
        category: 'validation',
        message: error.message || 'Please check the notebook title and try again.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'idempotency_deleted':
      return Object.freeze({
        tone: 'warning',
        category: 'conflict',
        message: error.message,
        retryable: false,
        liveRegion: 'alert',
      });
    case 'conflict':
      return Object.freeze({
        tone: 'warning',
        category: 'conflict',
        message:
          error.message ||
          'This cloud notebook was updated elsewhere. Review the latest title before saving again.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'rate_limited':
      return Object.freeze({
        tone: 'warning',
        category: 'rate_limited',
        message: formatRateLimitedMessage(error.retryAfterSeconds),
        retryable: true,
        liveRegion: 'alert',
      });
    case 'timeout':
    case 'unavailable':
      return Object.freeze({
        tone: 'error',
        category: 'network',
        message: error.message,
        retryable: true,
        liveRegion: 'alert',
      });
  }
}

export function formatSharingErrorFeedback(error: CloudSharingError): CloudFeedback {
  switch (error.kind) {
    case 'unauthenticated':
      return Object.freeze({
        tone: 'error',
        category: 'unauthenticated',
        message: 'Your cloud session expired. Sign in with Google again to continue.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'forbidden':
    case 'owner_protected':
      return Object.freeze({
        tone: 'error',
        category: 'forbidden',
        message: error.message,
        retryable: false,
        liveRegion: 'alert',
      });
    case 'not_found':
      return createUnavailableNotebookFeedback();
    case 'invalid_invitation':
      return Object.freeze({
        tone: 'error',
        category: 'invalid_invitation',
        message: 'This invitation link or code is invalid or has expired.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'already_member':
      return Object.freeze({
        tone: 'info',
        category: 'conflict',
        message: error.message || 'You already have access to this cloud notebook.',
        retryable: false,
        liveRegion: 'status',
      });
    case 'limit_reached':
    case 'already_accepted':
      return Object.freeze({
        tone: 'warning',
        category: 'conflict',
        message: error.message,
        retryable: false,
        liveRegion: 'alert',
      });
    case 'rate_limited':
      return Object.freeze({
        tone: 'warning',
        category: 'rate_limited',
        message: formatRateLimitedMessage(error.retryAfterSeconds),
        retryable: true,
        liveRegion: 'alert',
      });
    case 'validation':
      return Object.freeze({
        tone: 'error',
        category: 'validation',
        message: error.message || 'Please check the sharing settings and try again.',
        retryable: false,
        liveRegion: 'alert',
      });
    case 'timeout':
    case 'unavailable':
      return Object.freeze({
        tone: 'error',
        category: 'network',
        message: error.message,
        retryable: true,
        liveRegion: 'alert',
      });
  }
}
