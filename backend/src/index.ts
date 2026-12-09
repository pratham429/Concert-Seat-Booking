import { loadConfig } from './config.js';
import { createApp } from './server.js';

const config = loadConfig();
const { app, startSweeper, close } = createApp(config);

startSweeper();

const server = app.listen(config.port, () => {
  console.log(`Concert booking API listening on http://localhost:${config.port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  server.close(() => {
    close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
