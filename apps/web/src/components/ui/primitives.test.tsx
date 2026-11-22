import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AlertBanner,
  Avatar,
  Badge,
  Button,
  DialogHeader,
  Disclosure,
  EmptyState,
  GoogleSignInButton,
  MenuSelect,
  ProvisionalBrandMark,
  Select,
  SigmathBrandMark,
  TextField,
} from './index';

describe('Design System UI primitives (UX-011)', () => {
  it('renders branded GoogleSignInButton with local SVG G mark, accessible label, and loading state', () => {
    const idleHtml = renderToStaticMarkup(<GoogleSignInButton />);
    expect(idleHtml).toContain('Continue with Google');
    expect(idleHtml).toContain('#4285F4');
    expect(idleHtml).toContain('#34A853');
    expect(idleHtml).toContain('#FBBC05');
    expect(idleHtml).toContain('#EA4335');
    expect(idleHtml).toContain('ds-google-btn');

    const loadingHtml = renderToStaticMarkup(
      <GoogleSignInButton loading label="Redirecting to Google…" />,
    );
    expect(loadingHtml).toContain('disabled=""');
    expect(loadingHtml).toContain('Redirecting to Google…');
  });

  it('renders custom-styled Select preserving native select and option semantics', () => {
    const html = renderToStaticMarkup(
      <Select id="cell-pick" label="Selected cell" defaultValue="c1">
        <option value="c1">Cell 01 — Theorem</option>
        <option value="c2">Cell 02 — Proof</option>
      </Select>,
    );
    expect(html).toContain('ds-select-wrap');
    expect(html).toContain('<select');
    expect(html).toContain('for="cell-pick"');
    expect(html).toContain('Cell 01 — Theorem');
  });

  it('renders TextField with error ARIA bindings and Disclosure collapsed by default', () => {
    const fieldHtml = renderToStaticMarkup(
      <TextField
        id="nb-title"
        label="Notebook title"
        hint="Max 200 characters"
        error="Title is required"
      />,
    );
    expect(fieldHtml).toContain('aria-invalid="true"');
    expect(fieldHtml).toContain('role="alert"');
    expect(fieldHtml).toContain('aria-describedby="nb-title-error nb-title-hint"');

    const discHtml = renderToStaticMarkup(
      <Disclosure summary="Technical details">
        <span>Protocol v1</span>
      </Disclosure>,
    );
    expect(discHtml).toContain('<details class="ds-disclosure">');
    expect(discHtml).not.toContain(' open=""');
  });

  it('renders Avatar safely (rejects non-HTTPS src and falls back to initial) and core layout primitives', () => {
    const unsafeAvatar = renderToStaticMarkup(
      <Avatar name="Emmy Noether" src="javascript:alert(1)" />,
    );
    expect(unsafeAvatar).not.toContain('<img');
    expect(unsafeAvatar).toContain('>E<');

    const httpsAvatar = renderToStaticMarkup(
      <Avatar name="Emmy Noether" src="https://lh3.googleusercontent.com/avatar.png" />,
    );
    expect(httpsAvatar).toContain('<img');
    expect(httpsAvatar.toLowerCase()).toContain('referrerpolicy="no-referrer"');

    const composed = renderToStaticMarkup(
      <div>
        <DialogHeader
          headingId="h"
          title="Settings"
          subtitle="Manage preferences"
          icon={<ProvisionalBrandMark />}
          closeLabel="Close settings"
          onClose={() => undefined}
        />
        <AlertBanner tone="error" role="alert">
          Connection failed
        </AlertBanner>
        <Badge tone="success">Connected</Badge>
        <EmptyState title="No records" description="Create a record to begin." />
        <Button variant="primary">Save</Button>
      </div>,
    );
    expect(composed).toContain('Settings');
    expect(composed).toContain('Connection failed');
    expect(composed).toContain('Connected');
    expect(composed).toContain('ds-btn-primary');
  });

  it('renders accessible MenuSelect combobox primitive and polite status AlertBanner (UX-SELECT-01 + UX-ERROR-01)', () => {
    const selectHtml = renderToStaticMarkup(
      <MenuSelect
        id="invite-role"
        label="Role"
        value="viewer"
        options={[
          { value: 'viewer', label: 'Viewer', description: 'Read-only metadata access' },
          { value: 'editor', label: 'Editor', description: 'Collaborator metadata access' },
        ]}
        onValueChange={() => undefined}
      />,
    );
    expect(selectHtml).toContain('role="combobox"');
    expect(selectHtml).toContain('for="invite-role"');
    expect(selectHtml).toContain('id="invite-role"');
    expect(selectHtml).toContain('ds-menu-select-trigger');
    expect(selectHtml).toContain('Viewer');

    const disabledHtml = renderToStaticMarkup(
      <MenuSelect
        aria-label="Role for Bob Galois"
        value="editor"
        disabled
        options={[
          { value: 'editor', label: 'Editor' },
          { value: 'viewer', label: 'Viewer' },
        ]}
        onValueChange={() => undefined}
      />,
    );
    expect(disabledHtml).toContain('aria-label="Role for Bob Galois"');
    expect(disabledHtml).toContain('disabled=""');

    const statusAlertHtml = renderToStaticMarkup(
      <AlertBanner tone="info" role="status" testId="cloud-nb-notice">
        This notebook is no longer available to your account.
      </AlertBanner>,
    );
    expect(statusAlertHtml).toContain('role="status"');
    expect(statusAlertHtml).toContain('aria-live="polite"');
    expect(statusAlertHtml).toContain('ds-alert-info');
  });

  it('renders SigmathBrandMark using supplied artwork with aspect-preserving dimensions and accessibility options (BRAND-01)', () => {
    const decorativeHtml = renderToStaticMarkup(<SigmathBrandMark size={24} />);
    expect(decorativeHtml).toContain('src="/brand/sigmath-mark.webp"');
    expect(decorativeHtml).toContain('width="30"');
    expect(decorativeHtml).toContain('height="24"');
    expect(decorativeHtml).toContain('alt=""');
    expect(decorativeHtml).toContain('aria-hidden="true"');

    const semanticHtml = renderToStaticMarkup(
      <SigmathBrandMark size={28} decorative={false} />,
    );
    expect(semanticHtml).toContain('alt="Sigmath Notebook"');
    expect(semanticHtml).not.toContain('aria-hidden="true"');
  });
});
