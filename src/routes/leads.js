import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import {
  escapeCsvCell,
  formatStatusDisplay,
  generateLeadCode,
  normalizeStatus,
  parseLeadsFromCSV,
} from '../utils/csv.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});
const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
});

const DEFAULT_RECORDINGS_DIR = process.env.RECORDINGS_DIR || './uploads/recordings';

async function getRecordingsDirectory() {
  let configured = DEFAULT_RECORDINGS_DIR;
  try {
    const setting = await prisma.appSetting.findUnique({
      where: { settingKey: 'recordings_dir' },
    });
    if (setting?.settingValue?.trim()) {
      configured = setting.settingValue.trim();
    }
  } catch {
    // Fallback to env/default if app_settings table not ready
  }
  const resolved = path.isAbsolute(configured)
    ? configured
    : path.resolve(process.cwd(), configured);
  await fs.promises.mkdir(resolved, { recursive: true });
  return { rawPath: configured, resolvedPath: resolved };
}

router.use(authenticate);

function isSameLocalDay(dateA, dateB) {
  return (
    dateA.getFullYear() === dateB.getFullYear() &&
    dateA.getMonth() === dateB.getMonth() &&
    dateA.getDate() === dateB.getDate()
  );
}

const LEAD_INCLUDE = {
  assignedTo: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
  callLogs: {
    orderBy: { calledAt: 'desc' },
    select: {
      id: true,
      leadId: true,
      agentId: true,
      agentName: true,
      statusAfter: true,
      callType: true,
      phoneNumber: true,
      deviceCallId: true,
      recordingPath: true,
      recordingMime: true,
      duration: true,
      note: true,
      calledAt: true,
    },
  },
};

// Get leads & KPIs (Admin gets all; Telecaller gets only assigned leads)
router.get('/', async (req, res) => {
  try {
    const { search = '', status = 'ALL', assignedTo = 'ALL' } = req.query;
    const isAdmin = req.user.role === 'ADMIN';

    const where = {};

    if (!isAdmin) {
      where.assignedToId = req.user.id;
    } else if (assignedTo === 'UNASSIGNED') {
      where.assignedToId = null;
    } else if (assignedTo !== 'ALL' && assignedTo !== '') {
      const parsedAgentId = Number(assignedTo);
      if (Number.isInteger(parsedAgentId)) {
        where.assignedToId = parsedAgentId;
      }
    }

    if (status && status !== 'ALL') {
      const normalized = normalizeStatus(status);
      if (normalized) {
        where.status = normalized;
      }
    }

    const searchTerm = String(search).trim();
    if (searchTerm) {
      where.OR = [
        { name: { contains: searchTerm } },
        { phone: { contains: searchTerm } },
        { email: { contains: searchTerm } },
        { propertyInterest: { contains: searchTerm } },
        { location: { contains: searchTerm } },
        { leadCode: { contains: searchTerm } },
      ];
    }

    const leads = await prisma.lead.findMany({
      where,
      include: LEAD_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    // Compute role-specific KPIs from unfiltered scope
    const scopeWhere = isAdmin ? {} : { assignedToId: req.user.id };
    const allScopeLeads = await prisma.lead.findMany({
      where: scopeWhere,
      include: {
        callLogs: {
          select: { calledAt: true },
        },
      },
    });

    const now = new Date();
    const dueToday = allScopeLeads.filter(
      (l) =>
        l.nextFollowUp &&
        isSameLocalDay(new Date(l.nextFollowUp), now) &&
        l.status !== 'CLOSED' &&
        l.status !== 'NOT_INTERESTED'
    ).length;

    let kpis;
    if (isAdmin) {
      kpis = {
        totalLeads: allScopeLeads.length,
        unassignedLeads: allScopeLeads.filter((l) => !l.assignedToId).length,
        dueToday,
        siteVisits: allScopeLeads.filter((l) => l.status === 'SITE_VISIT').length,
        closedDeals: allScopeLeads.filter((l) => l.status === 'CLOSED').length,
      };
    } else {
      const callsToday = allScopeLeads.reduce((sum, l) => {
        const countToday = l.callLogs.filter((log) =>
          isSameLocalDay(new Date(log.calledAt), now)
        ).length;
        return sum + countToday;
      }, 0);

      kpis = {
        dueToday,
        newLeads: allScopeLeads.filter((l) => l.status === 'NEW').length,
        callsToday,
        totalAssigned: allScopeLeads.length,
      };
    }

    return res.json({ leads, kpis });
  } catch (err) {
    console.error('Fetch leads error:', err);
    return res.status(500).json({ error: 'Failed to fetch leads.' });
  }
});

// Export complete leads & call history report as CSV (Admin only)
router.get('/export-csv', requireRole('ADMIN'), async (req, res) => {
  try {
    const leads = await prisma.lead.findMany({
      include: LEAD_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    const extraColumnsMap = new Map();
    for (const lead of leads) {
      if (Array.isArray(lead.extraData)) {
        for (const item of lead.extraData) {
          if (item?.key && !extraColumnsMap.has(item.key)) {
            extraColumnsMap.set(item.key, item.label || item.key);
          }
        }
      }
    }
    const extraKeys = Array.from(extraColumnsMap.keys());
    const extraHeaders = extraKeys.map((k) => extraColumnsMap.get(k));

    const headers = [
      'Lead Code',
      'Client Name',
      'Phone',
      'Email',
      'Property Interest',
      'Budget',
      'Location',
      'Source',
      'Current Status',
      'Assigned Telecaller',
      'Next Follow-up',
      'Total Calls Made',
      'Latest Call Note',
      'Last Updated',
      ...extraHeaders,
    ];

    const rows = leads.map((lead) => {
      const latestLog = lead.callLogs?.[0] || null;
      const extraValueMap = new Map();
      if (Array.isArray(lead.extraData)) {
        for (const item of lead.extraData) {
          if (item?.key) {
            extraValueMap.set(item.key, item.value ?? '');
          }
        }
      }

      return [
        lead.leadCode,
        lead.name,
        lead.phone,
        lead.email || '',
        lead.propertyInterest,
        lead.budget,
        lead.location,
        lead.source,
        formatStatusDisplay(lead.status),
        lead.assignedTo ? lead.assignedTo.name : 'Unassigned',
        lead.nextFollowUp
          ? new Date(lead.nextFollowUp).toLocaleString('en-IN')
          : 'Not Scheduled',
        lead.callLogs?.length || 0,
        latestLog ? latestLog.note : 'No calls logged yet',
        latestLog
          ? new Date(latestLog.calledAt).toLocaleString('en-IN')
          : new Date(lead.createdAt).toLocaleString('en-IN'),
        ...extraKeys.map((k) => extraValueMap.get(k) ?? ''),
      ];
    });

    const csvContent = [headers, ...rows]
      .map((row) => row.map(escapeCsvCell).join(','))
      .join('\n');

    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="LMR_Property_Developers_Complete_CRM_${dateStamp}.csv"`
    );
    return res.send('\uFEFF' + csvContent);
  } catch (err) {
    console.error('Export CSV error:', err);
    return res.status(500).json({ error: 'Failed to export CSV report.' });
  }
});

// Admin Storage Location Settings (where uploaded call recordings are saved on server)
router.get('/storage-settings', requireRole('ADMIN'), async (req, res) => {
  try {
    const info = await getRecordingsDirectory();
    return res.json({
      recordingsDir: info.rawPath,
      resolvedPath: info.resolvedPath,
    });
  } catch (err) {
    console.error('Get storage settings error:', err);
    return res.status(500).json({ error: 'Failed to load storage settings.' });
  }
});

router.put('/storage-settings', requireRole('ADMIN'), async (req, res) => {
  try {
    const rawDir = String(req.body?.recordingsDir || '').trim();
    if (!rawDir) {
      return res
        .status(400)
        .json({ error: 'Recordings directory path is required.' });
    }
    const resolved = path.isAbsolute(rawDir)
      ? rawDir
      : path.resolve(process.cwd(), rawDir);
    await fs.promises.mkdir(resolved, { recursive: true });

    await prisma.appSetting.upsert({
      where: { settingKey: 'recordings_dir' },
      update: { settingValue: rawDir },
      create: { settingKey: 'recordings_dir', settingValue: rawDir },
    });

    return res.json({
      recordingsDir: rawDir,
      resolvedPath: resolved,
    });
  } catch (err) {
    console.error('Update storage settings error:', err);
    return res.status(500).json({
      error: err.message || 'Failed to update recordings storage directory.',
    });
  }
});

// Return already-synced Android deviceCallIds for the current user's scope
// (Must be declared BEFORE GET /:id)
router.get('/synced-device-ids', async (req, res) => {
  try {
    const where =
      req.user.role === 'ADMIN'
        ? { deviceCallId: { not: null } }
        : {
            deviceCallId: { not: null },
            OR: [
              { agentId: req.user.id },
              { lead: { assignedToId: req.user.id } },
            ],
          };

    const logs = await prisma.callLog.findMany({
      where,
      select: {
        id: true,
        leadId: true,
        deviceCallId: true,
        recordingPath: true,
      },
      orderBy: { calledAt: 'desc' },
      take: 500,
    });

    return res.json({
      deviceCallIds: logs.map((l) => l.deviceCallId).filter(Boolean),
      syncedCalls: logs,
    });
  } catch (err) {
    console.error('Fetch synced device IDs error:', err);
    return res.status(500).json({ error: 'Failed to load synced call IDs.' });
  }
});

// Upload call recording audio file for a specific CallLog entry
router.post(
  '/calls/:callLogId/recording',
  audioUpload.single('recording'),
  async (req, res) => {
    try {
      const callLogId = Number(req.params.callLogId);
      if (!Number.isInteger(callLogId)) {
        return res.status(400).json({ error: 'Invalid callLogId.' });
      }

      if (!req.file) {
        return res.status(400).json({ error: 'Audio recording file is required.' });
      }

      const callLog = await prisma.callLog.findUnique({
        where: { id: callLogId },
        include: { lead: { select: { assignedToId: true } } },
      });

      if (!callLog) {
        return res.status(404).json({ error: 'Call log not found.' });
      }

      if (
        req.user.role === 'TELECALLER' &&
        callLog.agentId !== req.user.id &&
        callLog.lead?.assignedToId !== req.user.id
      ) {
        return res.status(403).json({
          error: 'You can only upload recordings for your own call logs.',
        });
      }

      const { resolvedPath } = await getRecordingsDirectory();
      const origExt = path.extname(req.file.originalname || '').toLowerCase();
      const safeExt = /^[a-z0-9.]{2,8}$/.test(origExt) ? origExt : '.m4a';
      const fileName = `call-${callLogId}-${Date.now()}${safeExt}`;
      const fullDest = path.join(resolvedPath, fileName);

      await fs.promises.writeFile(fullDest, req.file.buffer);

      const mimeType = req.file.mimetype || 'audio/mp4';
      const updated = await prisma.callLog.update({
        where: { id: callLogId },
        data: {
          recordingPath: fileName,
          recordingMime: mimeType,
        },
      });

      return res.status(201).json({
        callLogId: updated.id,
        recordingPath: updated.recordingPath,
        recordingMime: updated.recordingMime,
      });
    } catch (err) {
      console.error('Upload recording error:', err);
      return res.status(500).json({ error: 'Failed to upload call recording.' });
    }
  }
);

// Stream call recording audio for playback in Admin / Telecaller UI
router.get('/calls/:callLogId/recording', async (req, res) => {
  try {
    const callLogId = Number(req.params.callLogId);
    if (!Number.isInteger(callLogId)) {
      return res.status(400).json({ error: 'Invalid callLogId.' });
    }

    const callLog = await prisma.callLog.findUnique({
      where: { id: callLogId },
      include: { lead: { select: { assignedToId: true } } },
    });

    if (!callLog || !callLog.recordingPath) {
      return res.status(404).json({ error: 'Call recording not found.' });
    }

    if (
      req.user.role === 'TELECALLER' &&
      callLog.agentId !== req.user.id &&
      callLog.lead?.assignedToId !== req.user.id
    ) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const { resolvedPath } = await getRecordingsDirectory();
    const safeFileName = path.basename(callLog.recordingPath);
    const fullFilePath = path.join(resolvedPath, safeFileName);

    if (!fs.existsSync(fullFilePath)) {
      return res.status(404).json({ error: 'Recording file missing on server.' });
    }

    if (callLog.recordingMime) {
      res.setHeader('Content-Type', callLog.recordingMime);
    }
    return res.sendFile(fullFilePath);
  } catch (err) {
    console.error('Stream recording error:', err);
    return res.status(500).json({ error: 'Failed to stream call recording.' });
  }
});

// Get full single lead details + call logs (Admin or assigned Telecaller)
router.get('/:id', async (req, res) => {
  try {
    const leadId = Number(req.params.id);
    if (!Number.isInteger(leadId)) {
      return res.status(400).json({ error: 'Invalid lead ID.' });
    }

    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      include: LEAD_INCLUDE,
    });

    if (!lead) {
      return res.status(404).json({ error: 'Lead not found.' });
    }

    if (
      req.user.role === 'TELECALLER' &&
      lead.assignedToId !== req.user.id
    ) {
      return res.status(403).json({
        error: 'You can only view details for leads assigned to you.',
      });
    }

    return res.json({ lead });
  } catch (err) {
    console.error('Get lead details error:', err);
    return res.status(500).json({ error: 'Failed to load lead details.' });
  }
});

// Create single lead manually (Admin only)
router.post('/', requireRole('ADMIN'), async (req, res) => {
  try {
    const {
      name,
      phone,
      email,
      propertyInterest,
      budget,
      location,
      source,
      assignedToId,
    } = req.body || {};

    if (!name || !phone) {
      return res.status(400).json({ error: 'Client name and phone are required.' });
    }

    const parsedAssignee = assignedToId ? Number(assignedToId) : null;

    const lead = await prisma.lead.create({
      data: {
        leadCode: generateLeadCode(),
        name: String(name).trim(),
        phone: String(phone).trim(),
        email: email ? String(email).trim() : null,
        propertyInterest: propertyInterest
          ? String(propertyInterest).trim()
          : 'Residential Property',
        budget: budget ? String(budget).trim() : 'Not Specified',
        location: location ? String(location).trim() : 'General',
        source: source ? String(source).trim() : 'Manual Entry',
        status: 'NEW',
        assignedToId: Number.isInteger(parsedAssignee) ? parsedAssignee : null,
      },
      include: LEAD_INCLUDE,
    });

    return res.status(201).json({ lead });
  } catch (err) {
    console.error('Create lead error:', err);
    return res.status(500).json({ error: 'Failed to create lead.' });
  }
});

// Bulk CSV Import (Admin only) - supports multipart file upload or csvText payload
router.post(
  '/import-csv',
  requireRole('ADMIN'),
  upload.single('file'),
  async (req, res) => {
    try {
      let csvText = '';
      if (req.file) {
        csvText = req.file.buffer.toString('utf8');
      } else if (req.body?.csvText) {
        csvText = String(req.body.csvText);
      }

      if (!csvText.trim()) {
        return res.status(400).json({ error: 'CSV file or content is required.' });
      }

      const parsedRows = parseLeadsFromCSV(csvText);
      if (parsedRows.length === 0) {
        return res.status(400).json({
          error: 'No valid lead rows found in the uploaded CSV file.',
        });
      }

      const autoDistribute =
        req.body?.autoDistribute === true ||
        req.body?.autoDistribute === 'true';

      let activeAgents = [];
      if (autoDistribute) {
        activeAgents = await prisma.user.findMany({
          where: { role: 'TELECALLER', isActive: true },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
      }

      const createdLeads = await prisma.$transaction(
        parsedRows.map((row, index) => {
          const assignedToId =
            autoDistribute && activeAgents.length > 0
              ? activeAgents[index % activeAgents.length].id
              : null;

          return prisma.lead.create({
            data: {
              leadCode: generateLeadCode(index + 1),
              name: row.name,
              phone: row.phone,
              email: row.email,
              propertyInterest: row.propertyInterest,
              budget: row.budget,
              location: row.location,
              source: row.source,
              extraData: row.extraData,
              status: 'NEW',
              assignedToId,
            },
          });
        })
      );

      return res.status(201).json({
        importedCount: createdLeads.length,
        autoDistributed: autoDistribute && activeAgents.length > 0,
      });
    } catch (err) {
      console.error('CSV import error:', err);
      return res.status(500).json({ error: 'Failed to import CSV leads.' });
    }
  }
);

// Load 6 demo LMR real estate leads directly into MySQL (Admin only)
router.post('/seed-demo', requireRole('ADMIN'), async (req, res) => {
  try {
    const autoDistribute = Boolean(req.body?.autoDistribute);
    let activeAgents = [];
    if (autoDistribute) {
      activeAgents = await prisma.user.findMany({
        where: { role: 'TELECALLER', isActive: true },
        orderBy: { id: 'asc' },
        select: { id: true },
      });
    }

    const demoBatch = [
      {
        name: 'Karthikeyan S',
        phone: '+91 98409 31201',
        propertyInterest: '3 BHK Waterfront Apt',
        budget: '₹1.60 Cr',
        location: 'OMR Navalur',
        source: '99acres',
      },
      {
        name: 'Shruti Narayanan',
        phone: '+91 98845 77102',
        propertyInterest: '4 BHK Sky Villa',
        budget: '₹3.50 Cr',
        location: 'Boat Club',
        source: 'Direct Portal',
      },
      {
        name: 'Aravind Swamy',
        phone: '+91 97910 88203',
        propertyInterest: 'Commercial Retail Shop',
        budget: '₹1.90 Cr',
        location: 'T. Nagar',
        source: 'MagicBricks',
      },
      {
        name: 'Pooja Subramanian',
        phone: '+91 94442 66304',
        propertyInterest: '2 BHK Compact Flat',
        budget: '₹68 Lakhs',
        location: 'Medavakkam',
        source: 'Meta Campaign',
      },
      {
        name: 'Vijayakumar R',
        phone: '+91 99621 55405',
        propertyInterest: 'LMR Gated Villa Plot',
        budget: '₹85 Lakhs',
        location: 'Padur',
        source: 'Property Expo',
      },
      {
        name: 'Ananya Krishnan',
        phone: '+91 98412 44506',
        propertyInterest: '3 BHK Smart Apartment',
        budget: '₹1.25 Cr',
        location: 'Thiruvanmiyur',
        source: 'Website',
      },
    ];

    const created = await prisma.$transaction(
      demoBatch.map((item, idx) =>
        prisma.lead.create({
          data: {
            leadCode: generateLeadCode(idx + 10),
            ...item,
            status: 'NEW',
            assignedToId:
              autoDistribute && activeAgents.length > 0
                ? activeAgents[idx % activeAgents.length].id
                : null,
          },
        })
      )
    );

    return res.status(201).json({ importedCount: created.length });
  } catch (err) {
    console.error('Seed demo error:', err);
    return res.status(500).json({ error: 'Failed to load demo leads.' });
  }
});

// Bulk assign leads to a telecaller (Admin only)
router.patch('/bulk-assign', requireRole('ADMIN'), async (req, res) => {
  try {
    const { leadIds, assignedToId } = req.body || {};

    if (!Array.isArray(leadIds) || leadIds.length === 0) {
      return res.status(400).json({ error: 'leadIds array is required.' });
    }

    const numericIds = leadIds.map(Number).filter(Number.isInteger);
    const targetAgentId =
      assignedToId === null || assignedToId === '' ? null : Number(assignedToId);

    const result = await prisma.lead.updateMany({
      where: { id: { in: numericIds } },
      data: { assignedToId: targetAgentId },
    });

    return res.json({ updatedCount: result.count });
  } catch (err) {
    console.error('Bulk assign error:', err);
    return res.status(500).json({ error: 'Failed to bulk assign leads.' });
  }
});

// Assign single lead (Admin only)
router.patch('/:id/assign', requireRole('ADMIN'), async (req, res) => {
  try {
    const leadId = Number(req.params.id);
    const { assignedToId } = req.body || {};

    if (!Number.isInteger(leadId)) {
      return res.status(400).json({ error: 'Invalid lead ID.' });
    }

    const targetAgentId =
      assignedToId === null || assignedToId === '' ? null : Number(assignedToId);

    const lead = await prisma.lead.update({
      where: { id: leadId },
      data: { assignedToId: targetAgentId },
      include: LEAD_INCLUDE,
    });

    return res.json({ lead });
  } catch (err) {
    console.error('Single assign error:', err);
    return res.status(500).json({ error: 'Failed to assign lead.' });
  }
});

// Bulk delete leads (Admin only)
router.delete('/bulk', requireRole('ADMIN'), async (req, res) => {
  try {
    const { leadIds } = req.body || {};
    if (!Array.isArray(leadIds) || leadIds.length === 0) {
      return res.status(400).json({ error: 'leadIds array is required.' });
    }

    const numericIds = leadIds.map(Number).filter(Number.isInteger);
    const result = await prisma.lead.deleteMany({
      where: { id: { in: numericIds } },
    });

    return res.json({ deletedCount: result.count });
  } catch (err) {
    console.error('Bulk delete error:', err);
    return res.status(500).json({ error: 'Failed to delete selected leads.' });
  }
});

// Batch sync device call logs from the React Native Android companion app
router.post('/sync-device-calls', async (req, res) => {
  try {
    const { calls } = req.body || {};
    if (!Array.isArray(calls) || calls.length === 0) {
      return res.status(400).json({ error: 'calls array is required.' });
    }

    const scopeWhere =
      req.user.role === 'ADMIN' ? {} : { assignedToId: req.user.id };
    const candidateLeads = await prisma.lead.findMany({
      where: scopeWhere,
      select: {
        id: true,
        phone: true,
        status: true,
        nextFollowUp: true,
      },
    });

    const normalizePhoneTail = (val) => {
      const digits = String(val || '').replace(/\D/g, '');
      return digits.length > 10 ? digits.slice(-10) : digits;
    };

    const leadByPhone = new Map();
    for (const l of candidateLeads) {
      const tail = normalizePhoneTail(l.phone);
      if (tail && !leadByPhone.has(tail)) {
        leadByPhone.set(tail, l);
      }
    }

    let syncedCount = 0;
    let skippedDuplicate = 0;
    let unmatchedCount = 0;
    const createdLogs = [];

    for (const item of calls) {
      const deviceCallId = item.deviceCallId
        ? String(item.deviceCallId).slice(0, 80)
        : null;

      if (deviceCallId) {
        const exists = await prisma.callLog.findUnique({
          where: { deviceCallId },
          select: { id: true, leadId: true, deviceCallId: true, recordingPath: true },
        });
        if (exists) {
          skippedDuplicate++;
          createdLogs.push(exists);
          continue;
        }
      }

      let matchedLead = null;
      if (item.leadId) {
        matchedLead =
          candidateLeads.find((l) => l.id === Number(item.leadId)) || null;
      }
      if (!matchedLead && item.phoneNumber) {
        const tail = normalizePhoneTail(item.phoneNumber);
        matchedLead = leadByPhone.get(tail) || null;
      }

      if (!matchedLead) {
        unmatchedCount++;
        continue;
      }

      const requestedStatus = item.status
        ? normalizeStatus(item.status)
        : null;
      const nextStatus =
        requestedStatus ||
        (matchedLead.status === 'NEW' ? 'FOLLOW_UP' : matchedLead.status);

      const shouldClearFollowUp =
        nextStatus === 'CLOSED' || nextStatus === 'NOT_INTERESTED';
      let parsedFollowUp = matchedLead.nextFollowUp;
      if (shouldClearFollowUp) {
        parsedFollowUp = null;
      } else if (item.nextFollowUp) {
        const d = new Date(item.nextFollowUp);
        if (!Number.isNaN(d.getTime())) parsedFollowUp = d;
      }

      const callType = item.callType
        ? String(item.callType).toUpperCase().slice(0, 20)
        : 'OUTGOING';
      const duration = item.duration
        ? String(item.duration).slice(0, 20)
        : '00:00';
      const calledAt = item.calledAt ? new Date(item.calledAt) : new Date();
      const validCalledAt = Number.isNaN(calledAt.getTime())
        ? new Date()
        : calledAt;

      const defaultNote =
        callType === 'MISSED'
          ? 'Missed call recorded from mobile dialer.'
          : `${callType} call synced from mobile app (${duration}).`;

      const [createdLog] = await prisma.$transaction([
        prisma.callLog.create({
          data: {
            leadId: matchedLead.id,
            agentId: req.user.id,
            agentName: req.user.name,
            statusAfter: nextStatus,
            callType,
            phoneNumber: item.phoneNumber
              ? String(item.phoneNumber).slice(0, 40)
              : matchedLead.phone,
            deviceCallId,
            duration,
            note:
              item.note && String(item.note).trim()
                ? String(item.note).trim()
                : defaultNote,
            calledAt: validCalledAt,
          },
          select: {
            id: true,
            leadId: true,
            deviceCallId: true,
            recordingPath: true,
          },
        }),
        prisma.lead.update({
          where: { id: matchedLead.id },
          data: {
            status: nextStatus,
            nextFollowUp: parsedFollowUp,
          },
        }),
      ]);

      createdLogs.push(createdLog);
      syncedCount++;
    }

    return res.status(201).json({
      syncedCount,
      skippedDuplicate,
      unmatchedCount,
      createdLogs,
    });
  } catch (err) {
    console.error('Batch sync device calls error:', err);
    return res.status(500).json({ error: 'Failed to sync device call logs.' });
  }
});

// Log a telecaller call & update lead status + follow-up (Admin or assigned Telecaller)
router.post('/:id/calls', async (req, res) => {
  try {
    const leadId = Number(req.params.id);
    if (!Number.isInteger(leadId)) {
      return res.status(400).json({ error: 'Invalid lead ID.' });
    }

    const {
      status,
      nextFollowUp,
      note,
      duration,
      callType,
      phoneNumber,
      deviceCallId,
      calledAt,
    } = req.body || {};
    const normalizedStatus = normalizeStatus(status);

    if (!normalizedStatus) {
      return res.status(400).json({ error: 'Invalid lead status.' });
    }

    if (!note || !String(note).trim()) {
      return res.status(400).json({ error: 'Call discussion notes are required.' });
    }

    const existingLead = await prisma.lead.findUnique({
      where: { id: leadId },
    });

    if (!existingLead) {
      return res.status(404).json({ error: 'Lead not found.' });
    }

    if (
      req.user.role === 'TELECALLER' &&
      existingLead.assignedToId !== req.user.id
    ) {
      return res.status(403).json({
        error: 'You can only log calls for leads assigned to you.',
      });
    }

    const cleanDeviceCallId = deviceCallId
      ? String(deviceCallId).slice(0, 80)
      : null;

    const shouldClearFollowUp =
      normalizedStatus === 'CLOSED' || normalizedStatus === 'NOT_INTERESTED';

    let parsedFollowUp = null;
    if (!shouldClearFollowUp && nextFollowUp) {
      const d = new Date(nextFollowUp);
      if (!Number.isNaN(d.getTime())) {
        parsedFollowUp = d;
      }
    }

    let parsedCalledAt = new Date();
    if (calledAt) {
      const d = new Date(calledAt);
      if (!Number.isNaN(d.getTime())) {
        parsedCalledAt = d;
      }
    }

    if (cleanDeviceCallId) {
      const existingCall = await prisma.callLog.findUnique({
        where: { deviceCallId: cleanDeviceCallId },
      });
      if (existingCall && existingCall.leadId === leadId) {
        const updatedLead = await prisma.$transaction(async (tx) => {
          await tx.callLog.update({
            where: { id: existingCall.id },
            data: {
              statusAfter: normalizedStatus,
              duration: duration
                ? String(duration).slice(0, 20)
                : existingCall.duration,
              note: String(note).trim(),
            },
          });

          return tx.lead.update({
            where: { id: leadId },
            data: {
              status: normalizedStatus,
              nextFollowUp: parsedFollowUp,
            },
            include: LEAD_INCLUDE,
          });
        });
        return res.status(200).json({
          lead: updatedLead,
          callLogId: existingCall.id,
          updatedExisting: true,
        });
      }
    }

    let createdCallLogId = null;
    const updatedLead = await prisma.$transaction(async (tx) => {
      const createdLog = await tx.callLog.create({
        data: {
          leadId,
          agentId: req.user.id,
          agentName: req.user.name,
          statusAfter: normalizedStatus,
          callType: callType
            ? String(callType).toUpperCase().slice(0, 20)
            : 'MANUAL',
          phoneNumber: phoneNumber
            ? String(phoneNumber).slice(0, 40)
            : existingLead.phone,
          deviceCallId: cleanDeviceCallId,
          duration: duration ? String(duration).slice(0, 20) : '01:00',
          note: String(note).trim(),
          calledAt: parsedCalledAt,
        },
      });
      createdCallLogId = createdLog.id;

      return tx.lead.update({
        where: { id: leadId },
        data: {
          status: normalizedStatus,
          nextFollowUp: parsedFollowUp,
        },
        include: LEAD_INCLUDE,
      });
    });

    return res.status(201).json({ lead: updatedLead, callLogId: createdCallLogId });
  } catch (err) {
    console.error('Log call error:', err);
    return res.status(500).json({ error: 'Failed to log call and update lead.' });
  }
});

export default router;
