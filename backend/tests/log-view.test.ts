import { mapLogRow } from '../src/services/logViewService';

describe('mapLogRow', () => {
  it('maps an approved QR sign-in with its device', () => {
    const item = mapLogRow({
      id: 3,
      user_id: 10,
      user_email: 'user@example.com',
      account_id: 1,
      alias: 'main',
      type: 'login',
      details: JSON.stringify({ action: 'qr_login_approved', device: 'PC-25', ip: '1.2.3.4', location: 'Vitebsk' }),
      created_at: new Date('2026-03-22T10:00:00Z')
    });

    expect(item).toMatchObject({
      category: 'steam',
      eventKey: 'steam.login.qrApproved',
      details: { device: 'PC-25', ip: '1.2.3.4', location: 'Vitebsk' }
    });
  });

  it('maps registration toggle system events', () => {
    const item = mapLogRow({
      id: 1,
      user_id: 10,
      user_email: 'admin@example.com',
      account_id: null,
      alias: null,
      type: 'system',
      details: JSON.stringify({ event: 'registration_toggle', enabled: false }),
      created_at: new Date('2026-03-22T10:00:00Z')
    });

    expect(item).toMatchObject({
      category: 'security',
      eventKey: 'security.registration.toggled',
      context: { enabled: false },
      userEmail: 'admin@example.com'
    });
  });

  it('maps admin user deletion events', () => {
    const item = mapLogRow({
      id: 2,
      user_id: 10,
      user_email: 'admin@example.com',
      account_id: null,
      alias: null,
      type: 'system',
      details: JSON.stringify({
        event: 'admin_user_deleted',
        targetUserId: 42,
        targetEmail: 'user@example.com'
      }),
      created_at: new Date('2026-03-22T10:00:00Z')
    });

    expect(item).toMatchObject({
      category: 'security',
      eventKey: 'security.admin.userDeleted',
      context: { targetUserId: 42, targetEmail: 'user@example.com' },
      userEmail: 'admin@example.com'
    });
  });
});
