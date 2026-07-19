// ─── Prisma Database Client ──────────────────────────────────────
// A single shared instance of the Prisma client.
// NEVER create a new PrismaClient per request — that would open
// a new database connection pool every time and crash Postgres.

// Load .env file so DATABASE_URL is available
require('dotenv').config()

const { Pool } = require('pg')
const { PrismaPg } = require('@prisma/adapter-pg')
// Import the generated client from the standard path
const { PrismaClient } = require('@prisma/client')

const connectionString = process.env.DATABASE_URL
const pool = new Pool({ connectionString })
const adapter = new PrismaPg(pool)

const prisma = new PrismaClient({ adapter })

module.exports = { prisma }
