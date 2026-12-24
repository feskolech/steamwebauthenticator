import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { account, renderApp } from '../../test/render';
import { CodesPage } from './CodesPage';
import { secondsLeftAt, windowOf } from './totpClock';

const api = vi.hoisted(() => ({ accountApi: { list: vi.fn(), liveCodes: vi.fn() } }));
vi.mock('../../api', () => api);

const writeText = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  api.accountApi.list.mockResolvedValue({ items: [account()] });
});

describe('codes', () => {
  it('copies a code on click', async () => {
    writeText.mockResolvedValue(undefined);
    api.accountApi.liveCodes.mockResolvedValue({
      generatedAt: new Date().toISOString(),
      validForSec: 30,
      items: [{ accountId: 1, code: 'ABCDE' }]
    });
    renderApp(<CodesPage />);
    await screen.findByText('ABCDE');
    fireEvent.click(screen.getByRole('button', { name: 'Copy code for main' }));
    expect(writeText).toHaveBeenCalledWith('ABCDE');
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('marks an old code as expired when the server stops answering', async () => {
    const now = vi.spyOn(Date, 'now');
    const start = Math.ceil(performance.timeOrigin / 30_000) * 30_000 + 25_000;
    now.mockReturnValue(start);
    api.accountApi.liveCodes
      .mockResolvedValueOnce({ generatedAt: new Date(start).toISOString(), validForSec: 5, items: [{ accountId: 1, code: 'ABCDE' }] })
      .mockRejectedValue(new Error('offline'));
    renderApp(<CodesPage />);
    await screen.findByText('ABCDE');
    act(() => {
      now.mockReturnValue(start + 10_000);
    });
    await waitFor(() => expect(screen.getByText('Code expired')).toBeTruthy(), { timeout: 4_000 });
    expect((screen.getByRole('button', { name: /expired/ }) as HTMLButtonElement).disabled).toBe(true);
    now.mockRestore();
  });

  it('counts down inside the 30-second period', () => {
    expect(secondsLeftAt(60_000)).toBe(30);
    expect(secondsLeftAt(89_000)).toBe(1);
    expect(windowOf(89_999)).toBe(2);
    expect(windowOf(90_000)).toBe(3);
  });
});
