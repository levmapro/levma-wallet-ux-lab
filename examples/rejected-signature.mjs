import { stdout } from 'node:process';
import { rejectedSignatureScenario } from 'levma-wallet-ux-lab';

const outcome = await rejectedSignatureScenario.run();
stdout.write(`${rejectedSignatureScenario.id}: ${outcome}\n`);
