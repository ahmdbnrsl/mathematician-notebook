import {
  ArrowLeft,
  Check,
  Copy,
  Link2,
  LogOut,
  RefreshCw,
  Shield,
  UserMinus,
  Users,
  XCircle,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  AlertBanner,
  Badge,
  Button,
  MenuSelect,
  Spinner,
  type MenuSelectOption,
} from '../components/ui';
import {
  createInfoFeedback,
  createSuccessFeedback,
  formatSharingErrorFeedback,
  type CloudFeedback,
} from './cloudFeedback';
import type { CloudNotebookItem, CloudNotebookRole } from './cloudNotebooksClient';
import {
  buildShareInviteLink,
  createNotebookInvitation,
  leaveSharedNotebook,
  listNotebookInvitations,
  listNotebookMembers,
  revokeNotebookInvitation,
  revokeNotebookMember,
  updateNotebookMemberRole,
  type CloudNotebookInvitation,
  type CloudNotebookMember,
  type CloudShareRole,
} from './cloudSharingClient';

const INVITE_ROLE_OPTIONS: readonly MenuSelectOption[] = Object.freeze([
  { value: 'viewer', label: 'Viewer', description: 'Read-only metadata access' },
  { value: 'editor', label: 'Editor', description: 'Collaborator metadata access' },
]);

const INVITE_EXPIRY_OPTIONS: readonly MenuSelectOption[] = Object.freeze([
  { value: '24', label: '24 hours' },
  { value: '72', label: '3 days' },
  { value: '168', label: '7 days' },
]);

const MEMBER_ROLE_OPTIONS: readonly MenuSelectOption[] = Object.freeze([
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
]);

export interface CloudSharePanelProps {
  readonly apiBaseUrl: string;
  readonly notebook: CloudNotebookItem;
  readonly portalContainer?: HTMLElement | null;
  readonly onBack: () => void;
  readonly onLeftNotebook: (notebookId: string, title: string) => void;
  readonly onNotebookGone: (notebookId: string) => void;
  readonly onSessionExpired: (message: string) => void;
}

function formatRoleLabel(role: CloudNotebookRole): string {
  switch (role) {
    case 'owner':
      return 'Owner';
    case 'editor':
      return 'Editor';
    case 'viewer':
      return 'Viewer';
  }
}

function formatDateShort(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function invitationStatusTone(status: CloudNotebookInvitation['status']) {
  switch (status) {
    case 'pending':
      return 'accent' as const;
    case 'accepted':
      return 'success' as const;
    case 'expired':
      return 'warning' as const;
    case 'revoked':
      return 'neutral' as const;
  }
}

export function CloudSharePanel({
  apiBaseUrl,
  notebook,
  portalContainer = null,
  onBack,
  onLeftNotebook,
  onNotebookGone,
  onSessionExpired,
}: CloudSharePanelProps) {
  const mountedRef = useRef(true);
  const cancelRemoveRef = useRef<HTMLButtonElement>(null);
  const cancelLeaveRef = useRef<HTMLButtonElement>(null);

  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<readonly CloudNotebookMember[]>([]);
  const [invitations, setInvitations] = useState<readonly CloudNotebookInvitation[]>([]);
  const [feedback, setFeedback] = useState<CloudFeedback | null>(null);

  const [inviteRole, setInviteRole] = useState<CloudShareRole>('viewer');
  const [inviteExpiryHours, setInviteExpiryHours] = useState<number>(72);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [freshInvite, setFreshInvite] = useState<{
    readonly link: string;
    readonly token: string;
    readonly targetRole: CloudShareRole;
    readonly expiresAt: string;
  } | null>(null);
  const [copiedKind, setCopiedKind] = useState<'link' | 'code' | null>(null);

  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
  const [confirmRemoveMemberId, setConfirmRemoveMemberId] = useState<string | null>(null);
  const [removingMemberBusy, setRemovingMemberBusy] = useState(false);

  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);

  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [leavingBusy, setLeavingBusy] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function loadSharingState() {
    setLoading(true);
    setFeedback(null);
    const membersRes = await listNotebookMembers({ apiBaseUrl, notebookId: notebook.id });
    if (!mountedRef.current) return;

    if (!membersRes.ok) {
      setLoading(false);
      if (membersRes.error.kind === 'unauthenticated') {
        onSessionExpired(membersRes.error.message);
        return;
      }
      if (membersRes.error.kind === 'not_found') {
        onNotebookGone(notebook.id);
        return;
      }
      setFeedback(formatSharingErrorFeedback(membersRes.error));
      return;
    }

    setMembers(membersRes.members);

    if (notebook.isOwner) {
      const invRes = await listNotebookInvitations({ apiBaseUrl, notebookId: notebook.id });
      if (!mountedRef.current) return;
      if (!invRes.ok) {
        setLoading(false);
        if (invRes.error.kind === 'unauthenticated') {
          onSessionExpired(invRes.error.message);
          return;
        }
        if (invRes.error.kind === 'not_found') {
          onNotebookGone(notebook.id);
          return;
        }
        setFeedback(formatSharingErrorFeedback(invRes.error));
        return;
      }
      setInvitations(invRes.invitations);
    } else {
      setInvitations([]);
    }

    setLoading(false);
  }

  useEffect(() => {
    setFreshInvite(null);
    setFeedback(null);
    setConfirmRemoveMemberId(null);
    setConfirmingLeave(false);
    void loadSharingState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notebook.id, notebook.isOwner]);

  useEffect(() => {
    if (confirmRemoveMemberId) {
      cancelRemoveRef.current?.focus();
    }
  }, [confirmRemoveMemberId]);

  useEffect(() => {
    if (confirmingLeave) {
      cancelLeaveRef.current?.focus();
    }
  }, [confirmingLeave]);

  async function handleCreateInvite() {
    if (!notebook.isOwner || creatingInvite) return;
    setCreatingInvite(true);
    setFeedback(null);
    setCopiedKind(null);

    const res = await createNotebookInvitation({
      apiBaseUrl,
      notebookId: notebook.id,
      targetRole: inviteRole,
      expiresInHours: inviteExpiryHours,
    });
    if (!mountedRef.current) return;
    setCreatingInvite(false);

    if (!res.ok) {
      if (res.error.kind === 'unauthenticated') {
        onSessionExpired(res.error.message);
        return;
      }
      if (res.error.kind === 'not_found') {
        onNotebookGone(notebook.id);
        return;
      }
      setFeedback(formatSharingErrorFeedback(res.error));
      return;
    }

    const link = buildShareInviteLink(window.location.origin, res.inviteToken);
    setFreshInvite({
      link,
      token: res.inviteToken,
      targetRole: res.invitation.targetRole,
      expiresAt: res.invitation.expiresAt,
    });
    setInvitations((prev) => [res.invitation, ...prev]);
    setFeedback(
      createSuccessFeedback(
        `Created a single-use ${formatRoleLabel(res.invitation.targetRole).toLowerCase()} invite link.`,
      ),
    );
  }

  async function handleCopy(kind: 'link' | 'code', value: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        throw new Error('Clipboard unavailable');
      }
      setCopiedKind(kind);
    } catch {
      setFeedback(createInfoFeedback('Copy manually from the invite field below.'));
    }
  }

  async function handleRoleChange(member: CloudNotebookMember, nextRole: CloudShareRole) {
    if (!notebook.isOwner || member.isOwner || updatingMemberId || member.role === nextRole) return;
    setUpdatingMemberId(member.membershipId);
    setFeedback(null);

    const res = await updateNotebookMemberRole({
      apiBaseUrl,
      notebookId: notebook.id,
      membershipId: member.membershipId,
      role: nextRole,
    });
    if (!mountedRef.current) return;
    setUpdatingMemberId(null);

    if (!res.ok) {
      if (res.error.kind === 'unauthenticated') {
        onSessionExpired(res.error.message);
        return;
      }
      if (res.error.kind === 'not_found') {
        onNotebookGone(notebook.id);
        return;
      }
      setFeedback(formatSharingErrorFeedback(res.error));
      return;
    }

    setMembers((prev) =>
      prev.map((m) => (m.membershipId === member.membershipId ? res.member : m)),
    );
    setFeedback(
      createSuccessFeedback(`Updated ${res.member.displayName} to ${formatRoleLabel(res.member.role)}.`),
    );
  }

  async function handleConfirmRemoveMember(member: CloudNotebookMember) {
    if (!notebook.isOwner || member.isOwner || removingMemberBusy) return;
    setRemovingMemberBusy(true);
    setFeedback(null);

    const res = await revokeNotebookMember({
      apiBaseUrl,
      notebookId: notebook.id,
      membershipId: member.membershipId,
    });
    if (!mountedRef.current) return;
    setRemovingMemberBusy(false);

    if (!res.ok) {
      if (res.error.kind === 'unauthenticated') {
        onSessionExpired(res.error.message);
        return;
      }
      if (res.error.kind === 'not_found') {
        onNotebookGone(notebook.id);
        return;
      }
      setFeedback(formatSharingErrorFeedback(res.error));
      return;
    }

    setMembers((prev) => prev.filter((m) => m.membershipId !== member.membershipId));
    setConfirmRemoveMemberId(null);
    setFeedback(createSuccessFeedback(`Removed ${member.displayName}'s cloud access.`));
  }

  async function handleRevokeInvitation(inv: CloudNotebookInvitation) {
    if (!notebook.isOwner || revokingInviteId) return;
    setRevokingInviteId(inv.id);
    setFeedback(null);

    const res = await revokeNotebookInvitation({
      apiBaseUrl,
      notebookId: notebook.id,
      invitationId: inv.id,
    });
    if (!mountedRef.current) return;
    setRevokingInviteId(null);

    if (!res.ok) {
      if (res.error.kind === 'unauthenticated') {
        onSessionExpired(res.error.message);
        return;
      }
      if (res.error.kind === 'not_found') {
        onNotebookGone(notebook.id);
        return;
      }
      setFeedback(formatSharingErrorFeedback(res.error));
      return;
    }

    setInvitations((prev) => prev.map((item) => (item.id === inv.id ? res.invitation : item)));
    setFeedback(createSuccessFeedback('Revoked unused invitation.'));
  }

  async function handleConfirmLeave() {
    if (notebook.isOwner || leavingBusy) return;
    setLeavingBusy(true);
    setFeedback(null);

    const res = await leaveSharedNotebook({ apiBaseUrl, notebookId: notebook.id });
    if (!mountedRef.current) return;
    setLeavingBusy(false);

    if (!res.ok) {
      if (res.error.kind === 'unauthenticated') {
        onSessionExpired(res.error.message);
        return;
      }
      if (res.error.kind === 'not_found') {
        onNotebookGone(notebook.id);
        return;
      }
      setFeedback(formatSharingErrorFeedback(res.error));
      return;
    }

    onLeftNotebook(notebook.id, notebook.title);
  }

  return (
    <div className="cloud-share-panel" data-testid="cloud-share-panel">
      <div className="cloud-share-header">
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<ArrowLeft size={13} aria-hidden="true" />}
          onClick={onBack}
        >
          Back to cloud notebooks
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={loading}
          leadingIcon={<RefreshCw size={12} aria-hidden="true" />}
          onClick={() => void loadSharingState()}
        >
          Refresh
        </Button>
      </div>

      <div className="cloud-share-title-card">
        <div className="cloud-nb-card-head">
          <strong className="cloud-nb-title">{notebook.title}</strong>
          <Badge tone={notebook.isOwner ? 'success' : 'accent'}>
            {formatRoleLabel(notebook.accessRole)}
          </Badge>
        </div>
        <p className="cloud-share-subcopy">
          Private cloud metadata sharing. Local notebook cells on this device are never uploaded.
        </p>
      </div>

      {feedback ? (
        <AlertBanner
          tone={feedback.tone}
          role={feedback.liveRegion}
          testId={feedback.liveRegion === 'alert' ? 'cloud-share-error' : 'cloud-share-notice'}
          action={
            feedback.retryable ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={loading}
                onClick={() => void loadSharingState()}
              >
                Try again
              </Button>
            ) : null
          }
        >
          {feedback.message}
        </AlertBanner>
      ) : null}

      {notebook.isOwner ? (
        <section className="cloud-share-section" aria-label="Create private invitation">
          <div className="cloud-share-section-head">
            <h3 className="cloud-share-heading">
              <Link2 size={13} aria-hidden="true" />
              <span>Create invite link</span>
            </h3>
          </div>

          <div className="cloud-invite-controls">
            <MenuSelect
              id="cloud-invite-role"
              label="Role"
              value={inviteRole}
              options={INVITE_ROLE_OPTIONS}
              disabled={creatingInvite}
              portalContainer={portalContainer}
              onValueChange={(next) => setInviteRole(next as CloudShareRole)}
            />

            <MenuSelect
              id="cloud-invite-expiry"
              label="Expires in"
              value={String(inviteExpiryHours)}
              options={INVITE_EXPIRY_OPTIONS}
              disabled={creatingInvite}
              portalContainer={portalContainer}
              onValueChange={(next) => setInviteExpiryHours(Number(next))}
            />

            <div className="cloud-invite-submit">
              <Button
                variant="primary"
                size="sm"
                loading={creatingInvite}
                disabled={creatingInvite}
                leadingIcon={<Link2 size={13} aria-hidden="true" />}
                onClick={() => void handleCreateInvite()}
              >
                {creatingInvite ? 'Creating…' : 'Create invite'}
              </Button>
            </div>
          </div>

          {freshInvite ? (
            <div className="cloud-fresh-invite" data-testid="cloud-fresh-invite">
              <div className="cloud-fresh-invite-head">
                <strong>One-time invite ready</strong>
                <Badge tone="accent">{formatRoleLabel(freshInvite.targetRole)}</Badge>
              </div>
              <p className="cloud-share-subcopy">
                Copy now—this link is shown once and isn&apos;t sent by email. Expires{' '}
                {formatDateShort(freshInvite.expiresAt)}.
              </p>
              <label htmlFor="cloud-fresh-invite-link" className="cloud-sr-only">
                Copyable invitation link
              </label>
              <input
                id="cloud-fresh-invite-link"
                className="ds-input cloud-mono-input"
                type="text"
                readOnly
                value={freshInvite.link}
                onFocus={(e) => e.currentTarget.select()}
              />
              <div className="cloud-nb-inline-actions">
                <Button
                  size="sm"
                  variant="primary"
                  leadingIcon={
                    copiedKind === 'link' ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )
                  }
                  onClick={() => void handleCopy('link', freshInvite.link)}
                >
                  {copiedKind === 'link' ? 'Copied link' : 'Copy invite link'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={
                    copiedKind === 'code' ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )
                  }
                  onClick={() => void handleCopy('code', freshInvite.token)}
                >
                  {copiedKind === 'code' ? 'Copied code' : 'Copy code'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setFreshInvite(null)}>
                  Hide
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="cloud-share-section" aria-label="Notebook members">
        <div className="cloud-share-section-head">
          <h3 className="cloud-share-heading">
            <Users size={13} aria-hidden="true" />
            <span>People with access</span>
          </h3>
          {!loading ? <span className="cloud-nb-summary">{members.length}</span> : null}
        </div>

        {loading ? (
          <p className="cloud-status-note cloud-status-inline" aria-live="polite">
            <Spinner size={13} />
            <span>Loading members…</span>
          </p>
        ) : (
          <ul className="cloud-member-list" aria-label="Active notebook members">
            {members.map((member) => {
              const isConfirmingRemove = confirmRemoveMemberId === member.membershipId;
              const isRoleBusy = updatingMemberId === member.membershipId;
              return (
                <li key={member.membershipId} className="cloud-member-row">
                  <div className="cloud-member-main">
                    <div className="cloud-member-info">
                      <span className="cloud-member-name">
                        {member.displayName}
                        {member.isCurrentUser ? ' (You)' : ''}
                      </span>
                      <span className="cloud-nb-timestamps">
                        Added {formatDateShort(member.createdAt)}
                      </span>
                    </div>

                    <div className="cloud-member-controls">
                      {member.isOwner ? (
                        <Badge tone="success">
                          <Shield size={11} aria-hidden="true" />
                          <span>Owner</span>
                        </Badge>
                      ) : notebook.isOwner ? (
                        <>
                          <MenuSelect
                            aria-label={`Role for ${member.displayName}`}
                            value={member.role}
                            options={MEMBER_ROLE_OPTIONS}
                            disabled={isRoleBusy || removingMemberBusy}
                            wrapperClassName="cloud-role-select-wrap"
                            triggerClassName="cloud-role-select-trigger"
                            portalContainer={portalContainer}
                            onValueChange={(next) =>
                              void handleRoleChange(member, next as CloudShareRole)
                            }
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            className="cloud-danger-text"
                            disabled={isRoleBusy || removingMemberBusy}
                            aria-label={`Remove ${member.displayName}`}
                            leadingIcon={<UserMinus size={12} aria-hidden="true" />}
                            onClick={() => setConfirmRemoveMemberId(member.membershipId)}
                          >
                            Remove
                          </Button>
                        </>
                      ) : (
                        <Badge tone={member.role === 'editor' ? 'accent' : 'neutral'}>
                          {formatRoleLabel(member.role)}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {isConfirmingRemove ? (
                    <div
                      className="cloud-nb-delete-confirm"
                      role="region"
                      aria-label={`Confirm removing ${member.displayName}`}
                    >
                      <p>
                        <strong>Remove {member.displayName}?</strong>
                      </p>
                      <p className="cloud-nb-delete-note">
                        Their cloud access ends immediately on the next request.
                      </p>
                      <div className="cloud-nb-inline-actions">
                        <Button
                          ref={cancelRemoveRef}
                          size="sm"
                          variant="secondary"
                          disabled={removingMemberBusy}
                          onClick={() => setConfirmRemoveMemberId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          loading={removingMemberBusy}
                          disabled={removingMemberBusy}
                          onClick={() => void handleConfirmRemoveMember(member)}
                        >
                          {removingMemberBusy ? 'Removing…' : 'Remove access'}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {notebook.isOwner && !loading ? (
        <section className="cloud-share-section" aria-label="Sharing invitations">
          <div className="cloud-share-section-head">
            <h3 className="cloud-share-heading">
              <Link2 size={13} aria-hidden="true" />
              <span>Invitations</span>
            </h3>
            <span className="cloud-nb-summary">{invitations.length}</span>
          </div>

          {invitations.length === 0 ? (
            <p className="cloud-status-note">No invitations created for this notebook yet.</p>
          ) : (
            <ul className="cloud-invite-list" aria-label="Notebook invitations">
              {invitations.map((inv) => (
                <li key={inv.id} className="cloud-invite-row">
                  <div className="cloud-member-info">
                    <div className="cloud-nb-badges">
                      <Badge tone="neutral">{formatRoleLabel(inv.targetRole)}</Badge>
                      <Badge tone={invitationStatusTone(inv.status)}>{inv.status}</Badge>
                    </div>
                    <span className="cloud-nb-timestamps">
                      {inv.status === 'accepted' && inv.acceptedByDisplayName
                        ? `Accepted by ${inv.acceptedByDisplayName}`
                        : inv.status === 'revoked'
                          ? 'Revoked by owner'
                          : `Expires ${formatDateShort(inv.expiresAt)}`}
                    </span>
                  </div>
                  {inv.status === 'pending' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="cloud-danger-text"
                      loading={revokingInviteId === inv.id}
                      disabled={revokingInviteId !== null}
                      leadingIcon={<XCircle size={12} aria-hidden="true" />}
                      onClick={() => void handleRevokeInvitation(inv)}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {!notebook.isOwner ? (
        <section className="cloud-share-section" aria-label="Leave shared notebook">
          {confirmingLeave ? (
            <div
              className="cloud-nb-delete-confirm"
              role="region"
              aria-label={`Confirm leaving ${notebook.title}`}
            >
              <p>
                <strong>Leave &ldquo;{notebook.title}&rdquo;?</strong>
              </p>
              <p className="cloud-nb-delete-note">
                You will lose cloud access to this shared notebook. Any local notebooks on this
                device remain untouched.
              </p>
              <div className="cloud-nb-inline-actions">
                <Button
                  ref={cancelLeaveRef}
                  size="sm"
                  variant="secondary"
                  disabled={leavingBusy}
                  onClick={() => setConfirmingLeave(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  loading={leavingBusy}
                  disabled={leavingBusy}
                  onClick={() => void handleConfirmLeave()}
                >
                  {leavingBusy ? 'Leaving…' : 'Leave notebook'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="cloud-leave-bar">
              <span className="cloud-share-subcopy">
                Shared with you as {formatRoleLabel(notebook.accessRole).toLowerCase()}.
              </span>
              <Button
                size="sm"
                variant="secondary"
                className="cloud-danger-text"
                leadingIcon={<LogOut size={12} aria-hidden="true" />}
                onClick={() => setConfirmingLeave(true)}
              >
                Leave notebook
              </Button>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
