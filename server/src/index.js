import { config } from './config.js';
import { createApp } from './app.js';
import { startScheduler } from './scheduler.js';

const app = createApp();
app.listen(config.port, () => {
  console.log(`Event Tracker running on http://localhost:${config.port}`);
  if (!config.smtp) console.log('SMTP not configured: emails are written to data/outbox.log');
});
if (config.scheduler) startScheduler();
