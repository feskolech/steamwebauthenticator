const getAuthSessionInfo = jest.fn();
jest.mock('axios');
jest.mock('steam-session/dist/AuthenticationClient', () => ({
  __esModule: true,
  default: class {
    getAuthSessionInfo = getAuthSessionInfo;
    close() {}
  }
}));

import axios from 'axios';
import { listConfirmations } from '../src/services/steamService';

const ma: any = {
  account_name: 'main',
  shared_secret: Buffer.from('s'.repeat(20)).toString('base64'),
  identity_secret: Buffer.from('i'.repeat(20)).toString('base64')
};
const session = { steamid: '76561198000000001', steamLoginSecure: 'x', sessionid: 'y', oauthToken: 'token' };

beforeEach(() => {
  getAuthSessionInfo.mockReset();
  (axios.get as jest.Mock).mockImplementation(async (url: string) =>
    url.includes('GetAuthSessionsForAccount')
      ? { data: { response: { client_ids: ['1', '2'] } } }
      : { data: { success: true, conf: [] } }
  );
});

describe('listing sign-in requests', () => {
  it('skips an expired request and still returns the live one', async () => {
    getAuthSessionInfo
      .mockRejectedValueOnce(new Error('Expired'))
      .mockResolvedValueOnce({ version: 1, ip: '1.2.3.4', platformType: 1 });
    const items = await listConfirmations(ma, session);
    expect(items.map((item) => item.id)).toEqual(['auth:2']);
  });

  it('still fails on a session error', async () => {
    getAuthSessionInfo.mockRejectedValue(new Error('AccessDenied'));
    await expect(listConfirmations(ma, session)).rejects.toThrow('AccessDenied');
  });
});
