import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import agentRoutes from './routes/agents.js';
import leadRoutes from './routes/leads.js';
import { prisma } from './lib/prisma.js';

const app = express();
const PORT = Number(process.env.PORT || 5000);

const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);
app.use(express.json({ limit: '5mb' }));

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'LMR Property Developers CRM API',
    health: '/api/health',
  });
});

app.get('/api/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ok',
      service: 'LMR Property Developers CRM API',
      database: 'connected',
    });
  } catch (err) {
    res.status(500).json({
      status: 'error',
      service: 'LMR Property Developers CRM API',
      database: 'disconnected',
      detail: err.message,
    });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/agents', agentRoutes);
app.use('/api/leads', leadRoutes);

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

async function ensureColumn(table, column, alterSql) {
  const existing = await prisma.$queryRaw`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table} AND COLUMN_NAME = ${column}
  `;
  if (Array.isArray(existing) && existing.length === 0) {
    await prisma.$executeRawUnsafe(alterSql);
    console.log(`Added missing ${table}.${column} column`);
  }
}

async function ensureSchemaColumns() {
  try {
    await ensureColumn(
      'leads',
      'email',
      'ALTER TABLE `leads` ADD COLUMN `email` VARCHAR(191) NULL AFTER `phone`'
    );
    await ensureColumn(
      'leads',
      'extra_data',
      'ALTER TABLE `leads` ADD COLUMN `extra_data` JSON NULL AFTER `source`'
    );
    await ensureColumn(
      'call_logs',
      'call_type',
      "ALTER TABLE `call_logs` ADD COLUMN `call_type` VARCHAR(20) NOT NULL DEFAULT 'MANUAL' AFTER `status_after`"
    );
    await ensureColumn(
      'call_logs',
      'phone_number',
      'ALTER TABLE `call_logs` ADD COLUMN `phone_number` VARCHAR(40) NULL AFTER `call_type`'
    );
    await ensureColumn(
      'call_logs',
      'device_call_id',
      'ALTER TABLE `call_logs` ADD COLUMN `device_call_id` VARCHAR(80) NULL UNIQUE AFTER `phone_number`'
    );
    await ensureColumn(
      'call_logs',
      'recording_path',
      'ALTER TABLE `call_logs` ADD COLUMN `recording_path` VARCHAR(255) NULL AFTER `device_call_id`'
    );
    await ensureColumn(
      'call_logs',
      'recording_mime',
      'ALTER TABLE `call_logs` ADD COLUMN `recording_mime` VARCHAR(80) NULL AFTER `recording_path`'
    );
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS \`app_settings\` (
        \`setting_key\` VARCHAR(80) NOT NULL,
        \`setting_value\` TEXT NOT NULL,
        \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (\`setting_key\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  } catch (err) {
    console.warn('Schema column check skipped:', err.message);
  }
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`LMR Property Developers CRM Backend running on http://0.0.0.0:${PORT}`);
  if (!process.env.DATABASE_URL) {
    console.error('WARNING: DATABASE_URL environment variable is not set!');
  }
  if (!process.env.JWT_SECRET) {
    console.error('WARNING: JWT_SECRET environment variable is not set!');
  }
  ensureSchemaColumns();
});
