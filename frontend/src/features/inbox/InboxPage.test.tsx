import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { account, apiError, renderApp, request } from '../../test/render';
import { InboxPage } from './InboxPage';

const api = vi.hoisted(() => ({
  accountApi: { list: vi.fn(), liveCodes: vi.fn(), reconnect: vi.fn() },
  accountOrganizationApi: { get: vi.fn() },
  authApi: { reauthenticate: vi.fn() },
  steamApi: { queue: vi.fn(), confirmTrade: vi.fn(), rejectTrade: vi.fn(), confirmLogin: vi.fn(), rejectLogin: vi.fn() }
}));
vi.mock('../../api', () => api);

const list = () => screen.getByRole('region', { name: 'Inbox' });
const details = () => screen.getByRole('region', { name: 'Request details' });
const press = (code: string) => fireEvent.keyDown(window, { code });
/** Hotkeys pause for half a second after the selection moves by itself. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 550)));

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  api.accountApi.list.mockResolvedValue({ items: [account()] });
  api.accountApi.liveCodes.mockResolvedValue({ generatedAt: new Date().toISOString(), validForSec: 30, items: [] });
  api.steamApi.queue.mockResolvedValue({ items: [request('1'), request('2'), request('3')] });
});

describe('InboxPage', () => {
  it('removes an approved request at once and selects the next one', async () => {
    api.steamApi.confirmTrade.mockReturnValue(new Promise(() => undefined));
    renderApp(<InboxPage />, '/inbox');
    expect(await within(details()).findByRole('heading', { name: 'Trade 3' })).toBeTruthy();

    fireEvent.click(within(details()).getByRole('button', { name: 'Confirm' }));

    expect(api.steamApi.confirmTrade).toHaveBeenCalledWith(1, '3', 'n3');
    await within(details()).findByRole('heading', { name: 'Trade 2' });
    expect(within(list()).queryByText('Trade 3')).toBeNull();
  });

  it('brings the request back when Steam refuses', async () => {
    api.steamApi.confirmTrade.mockRejectedValue(apiError('STEAM_UNAVAILABLE', 502));
    renderApp(<InboxPage />, '/inbox');
    await within(details()).findByRole('heading', { name: 'Trade 3' });
    fireEvent.click(within(details()).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(within(list()).getByText('Trade 3')).toBeTruthy());
  });

  it('keeps the selection when a newer request arrives', async () => {
    renderApp(<InboxPage />, '/inbox?item=1:2');
    await within(details()).findByRole('heading', { name: 'Trade 2' });
    api.steamApi.queue.mockResolvedValue({ items: [request('1'), request('2'), request('3'), request('9')] });
    api.steamApi.rejectTrade.mockResolvedValue({ success: true });
    // Rejecting via the hotkey refetches the queue; request 2 must be the one that was decided.
    press('KeyR');
    await waitFor(() => expect(within(list()).getByText('Trade 9')).toBeTruthy());
    expect(api.steamApi.rejectTrade).toHaveBeenCalledTimes(1);
    expect(api.steamApi.rejectTrade).toHaveBeenCalledWith(1, '2', 'n2');
  });

  it('a double key press decides only one request', async () => {
    api.steamApi.confirmTrade.mockResolvedValue({ success: true });
    renderApp(<InboxPage />, '/inbox');
    await within(details()).findByRole('heading', { name: 'Trade 3' });
    await settle();
    press('KeyA');
    await within(details()).findByRole('heading', { name: 'Trade 2' });
    press('KeyA');
    expect(api.steamApi.confirmTrade).toHaveBeenCalledTimes(1);
  });

  it('uses the sign-in endpoints for sign-in requests', async () => {
    api.steamApi.queue.mockResolvedValue({
      items: [
        request('4', {
          kind: 'login',
          headline: 'Steam sign-in request from PC-25',
          summary: 'IP: 1.2.3.4 | Location: Vitebsk, Region, 55.19,30.20 | Platform: 1'
        })
      ]
    });
    api.steamApi.rejectLogin.mockResolvedValue({ success: true });
    renderApp(<InboxPage />, '/inbox');
    await within(details()).findByText('Vitebsk, Region');
    expect(within(details()).getByText('Steam desktop app')).toBeTruthy();
    fireEvent.click(within(details()).getByRole('button', { name: 'Reject' }));
    expect(api.steamApi.rejectLogin).toHaveBeenCalledWith(1, '4', 'n4');
    expect(await within(details()).findByText('Inbox is empty')).toBeTruthy();
  });

  it('shows both sides of a trade, and a placeholder when a picture fails', async () => {
    api.steamApi.queue.mockResolvedValue({
      items: [
        request('1', {
          oneSided: false,
          details: {
            give: [{ name: 'AK-47 | Redline', color: 'D2D2D2', amount: 2, icon: 'https://community.cloudflare.steamstatic.com/x' }],
            receive: [{ name: 'AWP | Asiimov', color: null, amount: 1, icon: null }]
          }
        })
      ]
    });
    renderApp(<InboxPage />, '/inbox');
    expect(await within(list()).findByText('AK-47 | Redline ×2 → AWP | Asiimov')).toBeTruthy();
    const pane = within(details());
    expect(await pane.findByText('You give')).toBeTruthy();
    expect(pane.getByText('×2')).toBeTruthy();
    expect(pane.getByText('AWP | Asiimov')).toBeTruthy();
    const picture = details().querySelector('li img')!;
    fireEvent.error(picture);
    expect(details().querySelector('li img')).toBeNull();
  });

  it('approve all skips sign-ins and one-sided trades', async () => {
    api.accountApi.list.mockResolvedValue({ items: [account(), account({ id: 2, alias: 'alt' })] });
    api.steamApi.queue.mockImplementation(async (id: number) => ({
      items:
        id === 2
          ? [request('5')]
          : [
              request('1'),
              request('2'),
              request('3', { kind: 'login', headline: 'Steam sign-in request from X' }),
              request('4', { summary: 'Knife | You will receive nothing' })
            ]
    }));
    api.steamApi.confirmTrade.mockResolvedValue({ success: true });
    renderApp(<InboxPage />, '/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'main', pressed: false }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 2' }));
    await waitFor(() => expect(api.steamApi.confirmTrade).toHaveBeenCalledTimes(2));
    expect(api.steamApi.confirmTrade.mock.calls.map((call) => call[1]).sort()).toEqual(['1', '2']);
    expect(api.steamApi.confirmLogin).not.toHaveBeenCalled();
  });

  it('a broken account can be reconnected from the banner, asking for the site password when needed', async () => {
    api.accountApi.list.mockResolvedValue({
      items: [account({ sessionHealth: { status: 'broken', canApproveQr: false, reason: 'revoked' } })]
    });
    api.accountApi.reconnect
      .mockRejectedValueOnce(apiError('SENSITIVE_AUTH_REQUIRED', 403))
      .mockResolvedValueOnce({ success: true });
    api.authApi.reauthenticate.mockResolvedValue({ success: true });
    renderApp(<InboxPage />, '/inbox');

    expect(await screen.findByText('Steam revoked the session')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    fireEvent.change(screen.getByLabelText('Steam password for main_login'), { target: { value: 'steam-pw' } });
    fireEvent.submit(document.getElementById('reconnect-form')!);

    fireEvent.change(await screen.findByLabelText('Current website password'), { target: { value: 'site-pw' } });
    fireEvent.submit(document.getElementById('sensitive-form')!);

    await waitFor(() => expect(api.accountApi.reconnect).toHaveBeenCalledTimes(2));
    expect(api.authApi.reauthenticate).toHaveBeenCalledWith('site-pw');
    expect(api.accountApi.reconnect).toHaveBeenLastCalledWith(1, { password: 'steam-pw' });
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull());
  });

  it('offers no reconnect while Steam itself is down', async () => {
    api.accountApi.list.mockResolvedValue({
      items: [account({ sessionHealth: { status: 'attention', canApproveQr: true, reason: 'steam_unavailable' } })]
    });
    renderApp(<InboxPage />, '/inbox');
    expect(await screen.findByText('Steam is not responding')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });
});
