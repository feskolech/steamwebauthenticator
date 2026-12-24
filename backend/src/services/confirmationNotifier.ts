import type { MaFile } from '../utils/mafile';
import { sendConfirmationCard, type CardItem, type CardOwner } from './confirmationCards';
import { generateSteamCode } from './steamService';
import { telegramCodeLine, telegramNextCodeIn, telegramNextSteamCode } from './telegramCopy';

/** Below this many seconds the code may expire before it is typed in, so the next one follows. */
const SHORT_CODE_SEC = 15;

export async function notifyRequest(owner: CardOwner, item: CardItem, ma: MaFile, withCode: boolean): Promise<void> {
  if (item.kind !== 'login' || !withCode) {
    await sendConfirmationCard(owner, item);
    return;
  }
  const secondsLeft = 30 - (Math.floor(Date.now() / 1000) % 30);
  const codeLine = telegramCodeLine(owner.language, generateSteamCode(ma.shared_secret), secondsLeft);
  if (secondsLeft >= SHORT_CODE_SEC) {
    await sendConfirmationCard(owner, item, { text: codeLine });
    return;
  }
  await sendConfirmationCard(owner, item, {
    text: `${codeLine}\n${telegramNextCodeIn(owner.language, secondsLeft)}`,
    delayedText: {
      build: () => telegramNextSteamCode(owner.language, item.alias, generateSteamCode(ma.shared_secret)),
      delayMs: (secondsLeft + 1) * 1000
    }
  });
}
