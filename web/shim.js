// The chain SDK expects Node's Buffer to exist. This must load before it does.
import { Buffer } from 'buffer';

globalThis.Buffer ??= Buffer;
