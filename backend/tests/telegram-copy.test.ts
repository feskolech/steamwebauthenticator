import { escapeHtml } from '../src/utils/html';
import {
  telegramCodeLine,
  telegramSessionBroken,
  telegramSessionRecovered
} from '../src/services/telegramCopy';

describe('telegram copy', () => {
  it('escapeHtml escapes special chars', () => {
    expect(escapeHtml('a_b<c>&"')).toBe('a_b&lt;c&gt;&amp;&quot;');
  });

  it('code line wraps the code in <code>', () => {
    expect(telegramCodeLine('ru', 'AB12C', 20)).toBe('Код Steam Guard: <code>AB12C</code> (истекает через 20с)');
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
