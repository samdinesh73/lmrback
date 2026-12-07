import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function todayAt(hour, minute = 0) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function main() {
  const passwordHash = await bcrypt.hash('Lmr@1234', 10);

  const admin = await prisma.user.upsert({
    where: { email: 'admin@lmrdevelopers.com' },
    update: {},
    create: {
      name: 'LMR Admin Control',
      email: 'admin@lmrdevelopers.com',
      passwordHash,
      role: 'ADMIN',
      phone: '+91 98400 00001',
    },
  });

  const priya = await prisma.user.upsert({
    where: { email: 'priya@lmrdevelopers.com' },
    update: {},
    create: {
      name: 'Telecaller 1 - Priya',
      email: 'priya@lmrdevelopers.com',
      passwordHash,
      role: 'TELECALLER',
      phone: '+91 98400 00002',
    },
  });

  const karthik = await prisma.user.upsert({
    where: { email: 'karthik@lmrdevelopers.com' },
    update: {},
    create: {
      name: 'Telecaller 2 - Karthik',
      email: 'karthik@lmrdevelopers.com',
      passwordHash,
      role: 'TELECALLER',
      phone: '+91 98400 00003',
    },
  });

  const existingLeads = await prisma.lead.count();
  if (existingLeads === 0) {
    const l1 = await prisma.lead.create({
      data: {
        leadCode: 'LMR-1001',
        name: 'Vikramaditya Nair',
        phone: '+91 98401 55210',
        propertyInterest: '3 BHK Sea-View Apt',
        budget: '₹1.85 Cr',
        location: 'ECR, Chennai',
        source: '99acres',
        status: 'FOLLOW_UP',
        assignedToId: priya.id,
        nextFollowUp: todayAt(16, 30),
      },
    });

    const l2 = await prisma.lead.create({
      data: {
        leadCode: 'LMR-1002',
        name: 'Meenakshi Sundaram',
        phone: '+91 98842 11904',
        propertyInterest: '4 BHK Independent Villa',
        budget: '₹3.20 Cr',
        location: 'Sholinganallur',
        source: 'MagicBricks',
        status: 'SITE_VISIT',
        assignedToId: priya.id,
        nextFollowUp: todayAt(17, 0),
      },
    });

    await prisma.lead.create({
      data: {
        leadCode: 'LMR-1003',
        name: 'Rohan Deshmukh',
        phone: '+91 99620 77412',
        propertyInterest: '2 BHK Smart Home',
        budget: '₹78 Lakhs',
        location: 'Porur',
        source: 'Meta Lead Ad',
        status: 'NEW',
        assignedToId: karthik.id,
      },
    });

    const l4 = await prisma.lead.create({
      data: {
        leadCode: 'LMR-1004',
        name: 'Dr. Kavitha Rajan',
        phone: '+91 94440 88321',
        propertyInterest: 'Commercial Office Space',
        budget: '₹2.40 Cr',
        location: 'Guindy',
        source: 'Website Inquiry',
        status: 'INTERESTED',
        assignedToId: karthik.id,
        nextFollowUp: todayAt(15, 0),
      },
    });

    const l5 = await prisma.lead.create({
      data: {
        leadCode: 'LMR-1005',
        name: 'Siddharth Malhotra',
        phone: '+91 97909 34119',
        propertyInterest: 'DTCP Approved Plot (2400 sqft)',
        budget: '₹65 Lakhs',
        location: 'Kelambakkam',
        source: 'Housing.com',
        status: 'CLOSED',
        assignedToId: priya.id,
      },
    });

    await prisma.lead.createMany({
      data: [
        {
          leadCode: 'LMR-1006',
          name: 'Anandhi Krishnan',
          phone: '+91 98410 66290',
          propertyInterest: '3 BHK Gated Community',
          budget: '₹1.15 Cr',
          location: 'Velachery',
          source: 'CSV Import',
          status: 'NEW',
        },
        {
          leadCode: 'LMR-1007',
          name: 'Prashanth Venkat',
          phone: '+91 95001 44820',
          propertyInterest: '2.5 BHK Apartment',
          budget: '₹92 Lakhs',
          location: 'Pallavaram',
          source: 'CSV Import',
          status: 'NEW',
        },
      ],
    });

    await prisma.callLog.createMany({
      data: [
        {
          leadId: l1.id,
          agentId: priya.id,
          agentName: priya.name,
          statusAfter: 'FOLLOW_UP',
          duration: '03:18',
          note: 'Discussed LMR Tower B availability. Client wants callback today evening after consulting spouse.',
        },
        {
          leadId: l2.id,
          agentId: priya.id,
          agentName: priya.name,
          statusAfter: 'SITE_VISIT',
          duration: '04:42',
          note: 'Confirmed luxury villa model house walkthrough at LMR Enclave. Cab pickup arranged.',
        },
        {
          leadId: l4.id,
          agentId: karthik.id,
          agentName: karthik.name,
          statusAfter: 'INTERESTED',
          duration: '05:10',
          note: 'Looking for 2,200 sq.ft bare-shell commercial unit near metro station. Shared floor plan on WhatsApp.',
        },
        {
          leadId: l5.id,
          agentId: priya.id,
          agentName: priya.name,
          statusAfter: 'CLOSED',
          duration: '06:05',
          note: 'Token advance of ₹2 Lakhs received for LMR Plot #42. Registration scheduled next week.',
        },
      ],
    });
  }

  console.log(`Seeded LMR Property Developers CRM (Admin ID: ${admin.id})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
