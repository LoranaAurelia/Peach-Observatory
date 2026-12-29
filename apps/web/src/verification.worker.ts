import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/web/pbkdf2';
self.onmessage = async (event) => {
  try {
    const solution = await solveChallenge({ challenge: event.data, deriveKey, timeout: 19000 });
    self.postMessage(solution ? { solution } : { error: 'VERIFY_TIMEOUT' });
  } catch {
    self.postMessage({ error: 'PROOF' });
  }
};
