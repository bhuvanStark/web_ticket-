import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checkDatabase, closeDatabase } from './config/database.js';
import { errorHandler } from './middleware/errorHandler.js';
import { rejectRoles } from './middleware/auth.js';
import { authByIp } from './middleware/rateLimit.js';

// Import all routes
import authRoutes from './routes/auth.js';
import serviceRequestsRouter from './routes/serviceRequests.js';
import roomsRouter from './routes/rooms.js';
import customersRouter from './routes/customers.js';
import locationsRouter from './routes/locations.js';
import techniciansRouter from './routes/technicians.js';
import adminRoutes from './routes/adminRoutes.js';
import technicianRoutes from './routes/technicianRoutes.js';
import teamMembersRouter from './routes/teamMembers.js';
import passwordResetRouter from './routes/passwordReset.js';
import projectsRouter from './routes/projects.js';
import projectActivitiesRouter from './routes/projectActivities.js';
import projectWorkspaceRouter from './routes/projectWorkspace.js';
// Attendance Category (V1) — separate module from Service Tickets and
// Projects. Additive only; see routes/attendance.js and
// routes/adminAttendance.js.
import attendanceRouter from './routes/attendance.js';
import adminAttendanceRouter from './routes/adminAttendance.js';
import technicianPushRouter from './routes/technicianPush.js';
// Sales & Back-Office Roles V1 — Admin-only identity management, separate
// from Technicians (never assignable to tickets/projects). Additive only.
import salesRouter from './routes/sales.js';
import backOfficeRouter from './routes/backOffice.js';
// TaskPro Sales Module V1 — leads (separate resource from the sales
// employee roster above). Additive only.
import leadsRouter from './routes/leads.js';
// Sales Daily Report (pipeline V2) — separate resource from leads.
import salesDailyReportsRouter from './routes/salesDailyReports.js';
// Admin Reports — technician performance (read-only). Additive.
import techReportsRouter from './routes/techReports.js';
// Quotation module (Back-Office Quote Managers). Additive.
import quotesRouter from './routes/quotes.js';
import tallyRouter from './routes/tally.js';
import stockRouter from './routes/stock.js';
// Shared item list: new-item requests from Stock (migration 061).
import itemRequestsRouter from './routes/itemRequests.js';
// Broadcasts — admin announcement popups for employees.
import broadcastsRouter from './routes/broadcasts.js';
import adminBroadcastsRouter from './routes/adminBroadcasts.js';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Behind Railway's (or any) reverse proxy every request arrives from the
// proxy's address; trusting the first X-Forwarded-For hop gives the rate
// limiters and password_resets.requested_ip the real client address.
// TRUST_PROXY overrides (e.g. "false" when exposed directly, "2" behind two).
const trustProxy = process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? '1' : 'false');
if (trustProxy !== 'false') app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// ============================================
// MIDDLEWARE
// ============================================

const allowedOrigins = new Set(
  (process.env.FRONTEND_URLS || process.env.FRONTEND_URL || 'http://localhost:3000,http://localhost:5173')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)
);

// Both customer and admin web clients call this API in development. Production
// deployments should set FRONTEND_URLS to their comma-separated HTTPS origins.
if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.add('http://localhost:3000');
  allowedOrigins.add('http://localhost:5173');
}

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error(`Origin ${origin} is not allowed by CORS`));
  },
  credentials: true
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Request logging middleware
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
  next();
});

// ============================================
// HEALTH CHECK
// ============================================

app.get('/health/live', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

app.get(['/health', '/health/ready'], async (req, res) => {
  try {
    const database = await checkDatabase();
    res.json({ status: 'OK', timestamp: new Date().toISOString(), uptime: process.uptime(), database });
  } catch (error) {
    res.status(503).json({ status: 'UNAVAILABLE', timestamp: new Date().toISOString(), database: { status: 'down' } });
  }
});

// ============================================
// API ROUTES - AUTHENTICATION (All users)
// ============================================

// Both routers are reachable without a token, so they are the only place a
// stranger can hammer the API: cap attempts per address (and, inside the
// password-reset router, per email) before any handler runs.
app.use('/api/auth', authByIp, authRoutes);
app.use('/api/password-reset', passwordResetRouter);

// ============================================
// API ROUTES - CUSTOMER ENDPOINTS
// ============================================

// Sales & Back-Office Roles V1 — these three routers gate only on
// requireAuth (any authenticated role), so Sales/Back-Office are explicitly
// denylisted ahead of them here; every other role's access is unchanged.
app.use('/api/service-requests', rejectRoles(['sales', 'back_office']), serviceRequestsRouter);
// Project Category (V1) — separate module from Service Tickets, sits
// directly below it in the admin nav. Additive only.
app.use('/api/projects', rejectRoles(['sales', 'back_office']), projectsRouter);
app.use('/api/project-activities', rejectRoles(['sales', 'back_office']), projectActivitiesRouter);
app.use('/api/project-workspace', projectWorkspaceRouter);
// Customer master data — never part of the Sales/Back-Office roles.
app.use('/api/rooms', rejectRoles(['sales', 'back_office']), roomsRouter);
app.use('/api/customers', rejectRoles(['sales', 'back_office']), customersRouter);
app.use('/api/locations', rejectRoles(['sales', 'back_office']), locationsRouter);
app.use('/api/technicians', techniciansRouter);
app.use('/api/team-members', teamMembersRouter);
// Attendance Category (V1) — technician self-service. Mounted before the
// generic /api/admin below so its own admin sub-routes are matched first.
app.use('/api/attendance', attendanceRouter);
app.use('/api/admin/attendance', adminAttendanceRouter);
// Sales & Back-Office Roles V1 — Admin-only rosters, kebab-case path for
// back-office matching this codebase's existing /api/team-members
// convention (the JWT role/DB table stay back_office, underscored).
app.use('/api/sales', salesRouter);
app.use('/api/back-office', backOfficeRouter);
app.use('/api/sales-leads', leadsRouter);
app.use('/api/sales-daily-reports', salesDailyReportsRouter);
app.use('/api/quotes', quotesRouter);
app.use('/api/tally', tallyRouter);
app.use('/api/stock', stockRouter);
app.use('/api/item-requests', itemRequestsRouter);
app.use('/api/broadcasts', broadcastsRouter);

// ============================================
// API ROUTES - ADMIN ENDPOINTS (Requires admin role)
// ============================================

app.use('/api/admin/tech-reports', techReportsRouter);
app.use('/api/admin/broadcasts', adminBroadcastsRouter);
app.use('/api/admin', adminRoutes);

// ============================================
// API ROUTES - TECHNICIAN ENDPOINTS (Requires technician role)
// ============================================

// Web Push subscriptions (ticket-assignment notifications). Mounted before
// the generic /api/technician router so its paths are matched first.
app.use('/api/technician/push', technicianPushRouter);
app.use('/api/technician', technicianRoutes);

// ============================================
// 404 HANDLER
// ============================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Not Found',
    message: `Route ${req.method} ${req.path} not found`
  });
});

// ============================================
// GLOBAL ERROR HANDLER
// ============================================

app.use(errorHandler);

// ============================================
// SERVER STARTUP
// ============================================

const startServer = async () => {
  try {
    console.log('Testing PostgreSQL connection...');
    await checkDatabase();
    console.log('PostgreSQL connection successful');

    const server = app.listen(PORT, () => {
      console.log(`
╔════════════════════════════════════════════════════════════╗
║         TaskTel Unified Backend                            ║
║         ✅ Server running on port ${PORT}                  ║
║         📍 http://localhost:${PORT}                        ║
║         🔗 Health Check: GET http://localhost:${PORT}/health ║
║         📚 API Base: http://localhost:${PORT}/api          ║
║                                                            ║
║         🎯 Serving:                                        ║
║         ├─ Customer Portal (Port 3000)                     ║
║         ├─ Admin Portal (Port 3000)                        ║
║         └─ Technician Portal (Port 3000)                   ║
║                                                            ║
║         📚 Routes:                                         ║
║         ├─ /api/auth/* (All users)                         ║
║         ├─ /api/service-requests/* (Customer)             ║
║         ├─ /api/rooms/* (Customer)                         ║
║         ├─ /api/customers/* (Customer)                     ║
║         ├─ /api/locations/* (Customer)                     ║
║         ├─ /api/admin/* (Admin only)                       ║
║         └─ /api/technician/* (Technician only)             ║
║                                                            ║
║         Environment: ${process.env.NODE_ENV || 'development'}    ║
╚════════════════════════════════════════════════════════════╝
      `);
    });

    const shutdown = async (signal) => {
      console.log(`${signal} received, shutting down`);
      server.close(async () => {
        await closeDatabase();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
    return server;
  } catch (error) {
    console.error('❌ Failed to start server:', error.message);
    process.exit(1);
  }
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startServer();
}

export default app;
export { startServer };
