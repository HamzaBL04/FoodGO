'use strict';

const config = require('./config');
const { openDatabase } = require('./db/connection');
const { createContext } = require('./context');
const { createApp } = require('./app');
const { seedDemoData, DEMO_ACCOUNTS } = require('./db/seedData');

const PING_SWEEP_MS = 10 * 60 * 1000;

/** ADR-0009: deletes expired courier positions now, then every 10 minutes. */
function startPingSweep(tracking, { everyMs = PING_SWEEP_MS, logger = console } = {}) {
  const sweep = () => {
    try {
      tracking.pruneOldPings();
    } catch (err) {
      logger.error(`[tracking] could not delete old positions: ${err.message}`);
    }
  };
  sweep();
  const timer = setInterval(sweep, everyMs);
  timer.unref(); // never keeps the process alive on its own
  return () => clearInterval(timer);
}

function start() {
  const db = openDatabase(config.dbFile);
  const ctx = createContext({ db });

  // First run: create the demo dataset so the app works straight after
  // `npm install && npm start`. `npm run seed` resets it at any time.
  if (ctx.repos.restaurants.listAll().length === 0) {
    seedDemoData(ctx.repos, { clock: ctx.clock, historyDays: 28 });
    console.log('First run: demo data created. Demo accounts:');
    console.log(JSON.stringify(DEMO_ACCOUNTS, null, 2));
  }

  const stopPingSweep = startPingSweep(ctx.components.tracking);
  const app = createApp(ctx);
  const server = app.listen(config.port, () => {
    console.log(`FoodGO running at http://localhost:${config.port}  (API docs: /api/docs)`);
  });

  const shutdown = () => {
    stopPingSweep();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (require.main === module) start();

module.exports = { start, startPingSweep };
