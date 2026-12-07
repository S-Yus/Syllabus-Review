import { generatePrimeSync } from "node:crypto";
import { RSAPBSSA } from "@cloudflare/blindrsa-ts";
let t=performance.now();
const pk = await RSAPBSSA.SHA384.generateKey({ modulusLength: 2048, publicExponent: Uint8Array.from([1,0,1]) }, (bits) => generatePrimeSync(bits, { safe: true, bigint: true }));
console.log("PBRSA keygen (OpenSSL safe primes) ms", (performance.now()-t).toFixed(0));
