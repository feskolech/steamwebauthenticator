import { escapeHtml } from '../src/utils/html';
import {
  telegramLoginCodeAlert,
  telegramSessionBroken,
  telegramSessionRecovered
} from '../src/services/telegramCopy';

describe('telegram copy', () => {
  it('escapeHtml escapes special chars', () => {
    expect(escapeHtml('a_b<c>&"')).toBe('a_b&lt;c&gt;&amp;&quot;');
  });

  it('login code alert escapes alias and wraps code in <code>', () => {
    const text = telegramLoginCodeAlert('ru', {
      alias: 'x<y',
      steamid: '1',
      confirmationId: '2',
      headline: 'h',
      summary: 's',
      code: 'AB12C',
      validForSec: 20
    });
    expect(text).toContain('x&lt;y');
    expect(text).toContain('<code>AB12C</code>');
  });

  it('session broken', () => {
    expect(telegramSessionBroken('ru', 'test_account', 'https://s/accounts/6')).toBe(
      '⚠️ <b>test_account</b>: Steam отозвал сессию. <a href="https://s/accounts/6">Переподключить</a>'
    );
    expect(telegramSessionBroken('en', 'test_account', 'https://s/accounts/6')).toBe(
      '⚠️ <b>test_account</b>: Steam revoked the session. <a href="https://s/accounts/6">Reconnect</a>'
    );
  });

  it('session recovered', () => {
    expect(telegramSessionRecovered('ru', 'test_account')).toBe('✅ <b>test_account</b> снова в строю');
    expect(telegramSessionRecovered('en', 'test_account')).toBe('✅ <b>test_account</b> is back online');
  });
});
