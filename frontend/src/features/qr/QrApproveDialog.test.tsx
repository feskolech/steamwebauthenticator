import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { account, apiError, renderApp } from '../../test/render';
import { normalizeQrUrl } from './decode';
import { QrApproveDialog } from './QrApproveDialog';

const api = vi.hoisted(() => ({
  accountApi: { list: vi.fn() },
  authApi: { reauthenticate: vi.fn() },
  steamApi: { approveQrLogin: vi.fn() }
}));
vi.mock('../../api', () => api);

const LINK = 'https://s.team/q/1/2650178934117';

async function enterLink(value: string) {
  fireEvent.change(await screen.findByLabelText('Link from the QR code'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
}

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  api.accountApi.list.mockResolvedValue({
    items: [account(), account({ id: 2, alias: 'dead', sessionHealth: { status: 'broken', canApproveQr: false, reason: 'revoked' } })]
  });
});

describe('QR sign-in', () => {
  it('goes from a link to the result and blocks accounts that cannot approve', async () => {
    api.steamApi.approveQrLogin.mockResolvedValue({ success: true, device: 'PC-25', ip: '1.2.3.4', location: 'Vitebsk' });
    renderApp(<QrApproveDialog onClose={() => undefined} />);
    await enterLink(LINK);

    expect(((await screen.findByRole('radio', { name: /dead/ })) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('radio', { name: /main/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Allow sign-in' }));

    expect(await screen.findByText('PC-25')).toBeTruthy();
    expect(api.steamApi.approveQrLogin).toHaveBeenCalledWith(1, LINK);
  });

  it('rejects a link that is not a Steam sign-in', async () => {
    renderApp(<QrApproveDialog onClose={() => undefined} />);
    await enterLink('https://example.com/q/1/2');
    expect(screen.getByRole('alert').textContent).toMatch(/not a Steam sign-in QR/);
  });

  it('returns to the first step when the code has expired', async () => {
    api.steamApi.approveQrLogin.mockRejectedValue(apiError('QR_EXPIRED', 410));
    renderApp(<QrApproveDialog onClose={() => undefined} />);
    await enterLink(LINK);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow sign-in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/expired/);
    expect(screen.getByLabelText('Link from the QR code')).toBeTruthy();
  });

  it('accepts only s.team challenge links', () => {
    expect(normalizeQrUrl(' s.team/q/1/123 ')).toBe('https://s.team/q/1/123');
    expect(normalizeQrUrl('https://s.team.evil.com/q/1/123')).toBeNull();
    expect(normalizeQrUrl('http://s.team/q/1/123')).toBeNull();
  });
});
