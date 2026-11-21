import { describe, expect, it } from 'vitest';
import {
  UNAVAILABLE_NOTEBOOK_FEEDBACK_MESSAGE,
  createUnavailableNotebookFeedback,
  formatCreateNotebookSuccessFeedback,
  formatInviteAcceptedFeedback,
  formatNotebookErrorFeedback,
  formatRenameNotebookSuccessFeedback,
  formatSharingErrorFeedback,
} from './cloudFeedback';

describe('UX-ERROR-01 Cloud Feedback & Anti-Enumeration Mapping', () => {
  it('maps HTTP 404 notebook/sharing errors to a safe generic anti-enumeration notice', () => {
    const nbNotFound = formatNotebookErrorFeedback({
      kind: 'not_found',
      message: 'Cloud notebook not found.',
    });
    const shareNotFound = formatSharingErrorFeedback({
      kind: 'not_found',
      message: 'Cloud notebook not found.',
    });

    for (const fb of [nbNotFound, shareNotFound, createUnavailableNotebookFeedback()]) {
      expect(fb.message).toBe(UNAVAILABLE_NOTEBOOK_FEEDBACK_MESSAGE);
      expect(fb.tone).toBe('info');
      expect(fb.liveRegion).toBe('status');
      expect(fb.retryable).toBe(false);
      // Never reveals whether deleted, revoked, or never existed
      expect(fb.message.toLowerCase()).not.toContain('deleted');
      expect(fb.message.toLowerCase()).not.toContain('revoked');
      expect(fb.message.toLowerCase()).not.toContain('not found');
    }
  });

  it('distinguishes actionable errors (role="alert") from polite success/info notices (role="status")', () => {
    const sessionExp = formatNotebookErrorFeedback({
      kind: 'unauthenticated',
      message: 'Session expired',
    });
    expect(sessionExp.liveRegion).toBe('alert');
    expect(sessionExp.tone).toBe('error');

    const forbidden = formatNotebookErrorFeedback({
      kind: 'forbidden',
      message: 'Only the cloud notebook owner can rename this record.',
    });
    expect(forbidden.liveRegion).toBe('alert');
    expect(forbidden.category).toBe('forbidden');

    const network = formatNotebookErrorFeedback({
      kind: 'unavailable',
      message: "Can't connect right now.",
    });
    expect(network.liveRegion).toBe('alert');
    expect(network.retryable).toBe(true);

    const rateLimited = formatSharingErrorFeedback({
      kind: 'rate_limited',
      message: 'Slow down',
      retryAfterSeconds: 30,
    });
    expect(rateLimited.liveRegion).toBe('alert');
    expect(rateLimited.tone).toBe('warning');
    expect(rateLimited.retryable).toBe(true);
    expect(rateLimited.message).toContain('30 seconds');

    const invalidInvite = formatSharingErrorFeedback({
      kind: 'invalid_invitation',
      message: 'raw token leak must not appear',
    });
    expect(invalidInvite.liveRegion).toBe('alert');
    expect(invalidInvite.message).toBe('This invitation link or code is invalid or has expired.');
    expect(invalidInvite.message).not.toContain('raw token');

    const conflict = formatNotebookErrorFeedback({
      kind: 'conflict',
      message: 'Updated elsewhere.',
      conflict: {
        currentTitle: 'Latest Title',
        currentMetadataRevision: 3,
        updatedAt: '2026-11-22T00:00:00.000Z',
      },
    });
    expect(conflict.liveRegion).toBe('alert');
    expect(conflict.tone).toBe('warning');
    expect(conflict.category).toBe('conflict');

    const accepted = formatInviteAcceptedFeedback('Algebra Seminar', 'editor');
    expect(accepted.liveRegion).toBe('status');
    expect(accepted.tone).toBe('success');
    expect(accepted.message).toBe('Joined "Algebra Seminar" as editor.');
  });

  it('reports duplicate-aware auto-allocated titles clearly on create and rename', () => {
    const exact = formatCreateNotebookSuccessFeedback('Research Notes', 'Research Notes', true);
    expect(exact.message).toBe('Created "Research Notes".');
    expect(exact.liveRegion).toBe('status');

    const suffixed = formatCreateNotebookSuccessFeedback(
      'Research Notes',
      'Research Notes (2)',
      true,
    );
    expect(suffixed.message).toContain('Created "Research Notes (2)"');
    expect(suffixed.message).toContain('already existed');

    const recovered = formatCreateNotebookSuccessFeedback(
      'Research Notes',
      'Research Notes',
      false,
    );
    expect(recovered.message).toContain('without creating a duplicate');

    const renamedExact = formatRenameNotebookSuccessFeedback('New Title', 'New Title');
    expect(renamedExact.message).toBe('Renamed to "New Title".');

    const renamedSuffixed = formatRenameNotebookSuccessFeedback('Algebra', 'Algebra (2)');
    expect(renamedSuffixed.message).toContain('Renamed to "Algebra (2)"');
    expect(renamedSuffixed.message).toContain('already used');
  });
});
