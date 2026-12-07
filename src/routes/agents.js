import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireRole } from '../middleware/auth.js';

const router = Router();

router.use(authenticate);

// List all telecallers with live performance metrics (Admin only)
router.get('/', requireRole('ADMIN'), async (req, res) => {
  try {
    const agents = await prisma.user.findMany({
      where: { role: 'TELECALLER' },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        isActive: true,
        createdAt: true,
        assignedLeads: {
          select: {
            id: true,
            status: true,
            _count: {
              select: { callLogs: true },
            },
          },
        },
      },
    });

    const formatted = agents.map((agent) => {
      const assignedCount = agent.assignedLeads.length;
      const callsMade = agent.assignedLeads.reduce(
        (sum, l) => sum + (l._count?.callLogs || 0),
        0
      );
      const activeCount = agent.assignedLeads.filter((l) =>
        ['NEW', 'FOLLOW_UP', 'INTERESTED'].includes(l.status)
      ).length;
      const siteVisitsCount = agent.assignedLeads.filter(
        (l) => l.status === 'SITE_VISIT'
      ).length;
      const closedCount = agent.assignedLeads.filter(
        (l) => l.status === 'CLOSED'
      ).length;

      return {
        id: agent.id,
        name: agent.name,
        email: agent.email,
        phone: agent.phone,
        isActive: agent.isActive,
        createdAt: agent.createdAt,
        stats: {
          assignedCount,
          callsMade,
          activeCount,
          siteVisitsCount,
          closedCount,
        },
      };
    });

    return res.json({ agents: formatted });
  } catch (err) {
    console.error('Get agents error:', err);
    return res.status(500).json({ error: 'Failed to load telecallers.' });
  }
});

// Create a new telecaller account (Admin only)
router.post('/', requireRole('ADMIN'), async (req, res) => {
  try {
    const { name, email, password, phone } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({
        error: 'Agent name, email, and initial password are required.',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existing) {
      return res.status(409).json({
        error: 'An account with this email already exists.',
      });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);

    const created = await prisma.user.create({
      data: {
        name: String(name).trim(),
        email: normalizedEmail,
        passwordHash,
        role: 'TELECALLER',
        phone: phone ? String(phone).trim() : null,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    return res.status(201).json({
      agent: {
        ...created,
        stats: {
          assignedCount: 0,
          callsMade: 0,
          activeCount: 0,
          siteVisitsCount: 0,
          closedCount: 0,
        },
      },
    });
  } catch (err) {
    console.error('Create agent error:', err);
    return res.status(500).json({ error: 'Failed to create telecaller agent.' });
  }
});

// Toggle telecaller active status (Admin only)
router.patch('/:id/status', requireRole('ADMIN'), async (req, res) => {
  try {
    const agentId = Number(req.params.id);
    const { isActive } = req.body || {};

    if (!Number.isInteger(agentId)) {
      return res.status(400).json({ error: 'Invalid agent ID.' });
    }

    const updated = await prisma.user.update({
      where: { id: agentId },
      data: { isActive: Boolean(isActive) },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        isActive: true,
      },
    });

    return res.json({ agent: updated });
  } catch (err) {
    console.error('Toggle agent status error:', err);
    return res.status(500).json({ error: 'Failed to update telecaller status.' });
  }
});

export default router;
