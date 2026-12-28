// Draws the avatars' faces for the page into public/miniatures/, from their models.
import { runnerImport } from 'vite';

const { module } = await runnerImport('./scripts/miniatures.ts', { configFile: false });
await module.makeMiniatures();
