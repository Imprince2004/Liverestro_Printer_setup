#!/usr/bin/env node

/**
 * Print Worker for Restaurant Machine
 * Polls production API for pending print jobs and prints locally
 */

import fs from 'fs';

// Made changes on 15-08-2026 by prince
import os from 'os';

import path from 'path';
import { execSync, spawnSync, spawn } from 'child_process';
import axios from 'axios';

// Load config
const configPath = process.argv[2] || './print-worker-config.json';
if (!fs.existsSync(configPath)) {
  console.error(`[ERROR] Config file not found: ${configPath}`);
  console.error(`Please create print-worker-config.json with:`);
  console.error(`{
  "api_url": "https://pos.liverestro.com/api/v1",
  "printer_token": "<YOUR_PRINTER_TOKEN>",
  "restaurant_id": 1,
  "polling_interval": 300
}`);
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

console.log(`==================================================`);
console.log(`Restaurant Print Worker`);
console.log(`Polling for print jobs from production`);
console.log(`Restaurant ID: ${config.restaurant_id}`);
console.log(`API: ${config.api_url.substring(0, 35)}...`);
console.log(`==================================================`);

let lastSuccessfulPoll = Date.now();
let backendConnected = true;
let printerConnected = true;
let firstPrinterCheck = true;
let firstBackendCheck = true;

function sanitizeLogMessage(message) {
  if (!message) return '';
  if (config && config.printer_token) {
    return message.replace(new RegExp(config.printer_token, 'g'), '[REDACTED_TOKEN]');
  }
  return message;
}

/**
 * Calculate visual column width of a string, accounting for Unicode combining marks (Gujarati/Hindi diacritics)
 */
function getVisualWidth(str) {
  if (!str) return 0;
  return str.replace(/[\u0A81-\u0ACD\u0901-\u094D\u0300-\u036F]/g, '').length;
}

/**
 * Utility to wrap long strings cleanly into an array of lines of max visual width
 */
function wrapText(text, maxWidth) {
  if (!text || typeof text !== 'string') return [];
  const words = text.split(/\s+/);
  const lines = [];
  let currentLine = '';

  for (const word of words) {
    if (!currentLine) {
      if (getVisualWidth(word) > maxWidth) {
        let remaining = word;
        while (getVisualWidth(remaining) > maxWidth) {
          let sliceLen = maxWidth;
          while (sliceLen > 0 && getVisualWidth(remaining.slice(0, sliceLen)) > maxWidth) {
            sliceLen--;
          }
          if (sliceLen <= 0) sliceLen = 1;
          lines.push(remaining.slice(0, sliceLen));
          remaining = remaining.slice(sliceLen);
        }
        currentLine = remaining;
      } else {
        currentLine = word;
      }
    } else if (getVisualWidth(currentLine + ' ' + word) <= maxWidth) {
      currentLine += ' ' + word;
    } else {
      lines.push(currentLine);
      if (getVisualWidth(word) > maxWidth) {
        let remaining = word;
        while (getVisualWidth(remaining) > maxWidth) {
          let sliceLen = maxWidth;
          while (sliceLen > 0 && getVisualWidth(remaining.slice(0, sliceLen)) > maxWidth) {
            sliceLen--;
          }
          if (sliceLen <= 0) sliceLen = 1;
          lines.push(remaining.slice(0, sliceLen));
          remaining = remaining.slice(sliceLen);
        }
        currentLine = remaining;
      } else {
        currentLine = word;
      }
    }
  }
  if (currentLine) {
    lines.push(currentLine);
  }
  return lines;
}

function writeHeartbeat(status) {
  try {
    const heartbeatPath = path.join(path.resolve('.'), 'heartbeat.json');
    fs.writeFileSync(heartbeatPath, JSON.stringify({
      timestamp: Date.now(),
      status: status,
      backend_connected: backendConnected,
      printer_connected: printerConnected,
      last_successful_poll: lastSuccessfulPoll
    }, null, 2), 'utf-8');
  } catch (e) {
    // Ignore heartbeat write errors to prevent crash
  }
}

function setBackendState(connected, errorMsg = "") {
  if (connected) {
    if (firstBackendCheck || !backendConnected) {
      console.log(`[INFO] Backend Connection Established`);
      firstBackendCheck = false;
    }
    backendConnected = true;
  } else {
    if (firstBackendCheck || backendConnected) {
      console.log(`[ERROR] Backend Connection Failed: ${sanitizeLogMessage(errorMsg)}`);
      firstBackendCheck = false;
    }
    backendConnected = false;
  }
}

function setPrinterState(connected, errorMsg = "") {
  if (connected) {
    if (firstPrinterCheck) {
      console.log(`[INFO] Printer Connection Established`);
      firstPrinterCheck = false;
    } else if (!printerConnected) {
      console.log(`[INFO] Printer Reconnected`);
    }
    printerConnected = true;
  } else {
    if (firstPrinterCheck) {
      console.log(`[ERROR] Printer Connection Failed: ${sanitizeLogMessage(errorMsg)}`);
      firstPrinterCheck = false;
    } else if (printerConnected) {
      console.log(`[ERROR] Printer Connection Lost: ${sanitizeLogMessage(errorMsg)}`);
    }
    printerConnected = false;
  }
}

import http from 'http';
import https from 'https';

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 10 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 10 });

// Create axios instance with auth and persistent HTTP Keep-Alive
const api = axios.create({
  baseURL: config.api_url,
  headers: {
    'Authorization': `Bearer ${config.printer_token}`
  },
  httpAgent,
  httpsAgent,
  timeout: 10000
});

/**
 * Execute local print command
 */
// Global Bridge Directory for cross-session storage
const GLOBAL_BRIDGE_DIR = path.join(process.env.ALLUSERSPROFILE || process.env.ProgramData || 'C:\\ProgramData', 'PrinterBridge');
try {
  if (!fs.existsSync(GLOBAL_BRIDGE_DIR)) {
    fs.mkdirSync(GLOBAL_BRIDGE_DIR, { recursive: true });
  }
} catch (e) { }

// Persistent Customer Address Cache
const CUSTOMER_ADDRESSES_FILE = fs.existsSync(GLOBAL_BRIDGE_DIR)
  ? path.join(GLOBAL_BRIDGE_DIR, '.customer_addresses.json')
  : path.join(path.resolve('.'), '.customer_addresses.json');
let customerAddresses = {};

function loadCustomerAddresses() {
  try {
    if (fs.existsSync(CUSTOMER_ADDRESSES_FILE)) {
      customerAddresses = JSON.parse(fs.readFileSync(CUSTOMER_ADDRESSES_FILE, 'utf-8'));
    }
  } catch (e) {
    customerAddresses = {};
  }
  // Remove legacy hardcoded seed entry if it was previously saved on disk
  if (customerAddresses["9408894448"] === "Vande Mataram Road, Gota, Ahmedabad") {
    delete customerAddresses["9408894448"];
    saveCustomerAddresses();
  }
}

function saveCustomerAddresses() {
  try {
    fs.writeFileSync(CUSTOMER_ADDRESSES_FILE, JSON.stringify(customerAddresses, null, 2), 'utf-8');
  } catch (e) { }
}

function rememberCustomerAddress(phone, address) {
  if (!phone || !address) return;
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  if (cleanPhone.length === 10 && address.trim().length > 5 && !address.trim().endsWith('Go')) {
    customerAddresses[cleanPhone] = address.trim();
    saveCustomerAddresses();
  }
}

function lookupCustomerAddress(phone, addressText = '') {
  if (phone) {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    if (cleanPhone.length === 10 && customerAddresses[cleanPhone]) {
      return customerAddresses[cleanPhone];
    }
  }
  return null;
}

function isPlaceholderAddress(addr) {
  if (!addr || typeof addr !== 'string') return true;
  const s = addr.trim();
  if (!s) return true;
  return /^(?:address\s+on\s+file|on\s+file|no\s+address|not\s+provided|not\s+available|n\/?a|none|null|undefined|-+)$/i.test(s);
}

function isIpAddress(str) {
  if (!str || typeof str !== 'string') return false;
  const s = str.trim();
  return /^(?:https?:\/\/)?(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?$/i.test(s) || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s);
}

/**
 * Recursively search job and content_data for full untruncated customer address
 */
function extractCustomerAddress(contentData, job) {
  let foundAddresses = [];

  function search(obj, depth = 0) {
    if (!obj || depth > 6) return;

    if (typeof obj === 'string') {
      const trimmedVal = obj.trim();
      if (trimmedVal.startsWith('{') || trimmedVal.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmedVal);
          search(parsed, depth + 1);
        } catch (e) { }
      }
      return;
    }

    if (typeof obj !== 'object' || obj === null) return;

    if (obj.address || obj.address_line1 || obj.street || obj.street_address || obj.delivery_address) {
      const part1 = (obj.address || obj.address_line1 || obj.street || obj.street_address || obj.delivery_address || '').trim();
      const part2 = (obj.address_line2 || obj.landmark || obj.area || obj.locality || '').trim();
      const part3 = (obj.city || obj.state || obj.pincode || obj.zip || '').trim();
      const combined = [part1, part2, part3].filter(p => p.length > 0 && !isIpAddress(p) && !p.includes('@') && !p.startsWith('http')).join(', ');
      if (combined.length > 5 && !isIpAddress(combined) && !isPlaceholderAddress(combined)) {
        foundAddresses.push(combined);
      }
    }

    for (const [key, value] of Object.entries(obj)) {
      // Never extract restaurant header/footer text inside raw receipt content as a customer address
      if (/^content$/i.test(key.trim())) continue;
      if (typeof value === 'string' && value.trim().length > 0) {
        const trimmedVal = value.trim();
        const isIpKey = /^(?:ip|ip_address|ipaddress|mac_address|server_ip|printer_ip|host|url|uri)$/i.test(key.trim());
        if (!isIpKey && /(?:address|addr|location|street|locality|destination|area|colony|society|landmark|shipping|delivery|house|flat|plot|room|sector)/i.test(key)) {
          if (!isIpAddress(trimmedVal) && !isPlaceholderAddress(trimmedVal) && !trimmedVal.includes('@') && !trimmedVal.startsWith('http') && trimmedVal.length > 3) {
            foundAddresses.push(trimmedVal);
          }
        }
        if (trimmedVal.startsWith('{') || trimmedVal.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmedVal);
            search(parsed, depth + 1);
          } catch (e) { }
        }
      } else if (typeof value === 'object' && value !== null) {
        search(value, depth + 1);
      }
    }
  }

  if (contentData) search(contentData);
  if (job) search(job);

  if (foundAddresses.length === 0) return null;
  foundAddresses.sort((a, b) => b.length - a.length);
  return foundAddresses[0];
}

/**
 * Replace truncated address or inject complete untruncated address into receipt text
 */
function injectCompleteAddress(content, completeAddress) {
  if (!completeAddress || typeof content !== 'string' || isIpAddress(completeAddress)) return content;

  const lines = content.split(/\r?\n/);
  let inCustomerSection = false;
  let replaced = false;
  const newLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^(?:Bill|Date|Name|Customer|Ph|Phone)\s*[:.\-]/i.test(trimmed)) {
      inCustomerSection = true;
    }
    if (/^[-=_*]{3,}$/.test(trimmed) && i > 0) {
      inCustomerSection = true;
    }

    if (/^(?:item|qty|price|amount|grand\s*total|sub\s*total)/i.test(trimmed)) {
      inCustomerSection = false;
    }

    // Replace Address: line in customer section
    if (inCustomerSection && !replaced && /^(?:Address|Addr|Location|Delivery\s*Address)\s*[:.\-]?/i.test(trimmed)) {
      newLines.push(`Address: ${completeAddress}`);
      replaced = true;
      while (i + 1 < lines.length) {
        const nextTrimmed = lines[i + 1].trim();
        if (nextTrimmed.length > 0 && !nextTrimmed.includes(':') && !/^[-=_*]{3,}$/.test(nextTrimmed) && !/^(token|item|tot|total|sub|grand|cashier|ph|phone)/i.test(nextTrimmed)) {
          i++;
        } else {
          break;
        }
      }
      continue;
    }

    // Replace unlabelled street/road address lines in customer section
    if (inCustomerSection && !replaced && !trimmed.includes(':') && /(?:street|road|rd|st|sector|sec|nagar|floor|shop|plot|near|opp|opposite|behind|complex|market|colony|chowk|marg|lane|block|city|pincode|pin|\d{6})/i.test(trimmed)) {
      newLines.push(`Address: ${completeAddress}`);
      replaced = true;
      continue;
    }

    newLines.push(line);
  }

  if (!replaced) {
    const finalLines = [];
    let injected = false;
    let passedItemsOrFooter = false;
    for (const line of newLines) {
      const t = line.trim();
      if (/^(?:item|qty|price|amount|grand\s*total|sub\s*total|thank\s*you)/i.test(t)) {
        passedItemsOrFooter = true;
      }
      finalLines.push(line);
      // Only inject below customer Ph: line in the header/customer section, NEVER after restaurant footer Ph:
      if (!injected && !passedItemsOrFooter && /^(?:Ph|Phone|Mob|Mobile|Contact|Tel)\s*[:.\-]/i.test(t)) {
        finalLines.push(`Address: ${completeAddress}`);
        injected = true;
      }
    }
    if (!injected) {
      for (let j = 0; j < finalLines.length; j++) {
        if (/^(?:Bill|Name|Customer)\s*[:.\-]/i.test(finalLines[j].trim())) {
          finalLines.splice(j + 1, 0, `Address: ${completeAddress}`);
          injected = true;
          break;
        }
      }
    }
    return finalLines.join('\n');
  }

  return newLines.join('\n');
}

/**
 * Resolves which physical printer should receive the print job
 * Supports 1, 2, 3 or more printers based on job type, station, or category.
 */
function findPrinterInMap(printers, name) {
  if (!name || typeof name !== 'string' || !printers) return null;
  if (printers[name]) return printers[name];
  const cleanName = name.replace(/[\s\-_]/g, '').toLowerCase();
  for (const [key, val] of Object.entries(printers)) {
    const cleanKey = key.replace(/[\s\-_]/g, '').toLowerCase();
    if (cleanKey === cleanName || cleanKey.startsWith(cleanName) || cleanName.startsWith(cleanKey)) {
      return val;
    }
  }
  return null;
}

function resolvePrinterForJob(job, content, contentData) {
  const jobType = (job && job.job_type) ? String(job.job_type).toLowerCase().trim() : '';
  const isKitchen = jobType === 'kot' || jobType === 'kitchen' || isKOT(content);
  const isDelivery = jobType === 'delivery' || /\bdelivery\b/i.test(content);
  const printers = (config && typeof config.printers === 'object') ? config.printers : {};

  // Resolved default physical targets if not explicitly mapped
  const defaultKotTarget = config.kot_printer_name || printers.kot || printers.kitchen || printers['Kitchen Printer'] || printers['KOT Printer'] || config.printer_name || 'TP 3260-2';
  const defaultBillTarget = config.bill_printer_name || printers.bill || printers.cashier || printers['Default Bill Printer'] || printers['Bill Printer'] || config.printer_name || 'TP 3260-2';

  // Physical hardware device name / path from POS (e.g. "Device: _80Series2", "Device: TP 3260")
  let posDevice = null;
  if (job && typeof job === 'object') {
    posDevice = job.device_name || job.device_path || job.device || job.path || job.printer_device || job.printer_path || job.target_printer || job.assigned_printer || job.printer_name || job.printer;
  }
  if (!posDevice && contentData && typeof contentData === 'object') {
    posDevice = contentData.device_name || contentData.device_path || contentData.device || contentData.path || contentData.printer_device || contentData.printer_path || contentData.target_printer || contentData.printer_name || contentData.printer;
    if (!posDevice && contentData.order && typeof contentData.order === 'object') {
      posDevice = contentData.order.device_name || contentData.order.device_path || contentData.order.device || contentData.order.path || contentData.order.target_printer || contentData.order.printer_name || contentData.order.printer;
    }
  }

  // In-content print header directive: e.g. "Printer: KOT-Thermal" or "Device: Bill-Printer"
  if (!posDevice && typeof content === 'string') {
    const printerMatch = content.match(/^(?:Printer|Print\s*To|Station|Device)\s*:\s*(.+)$/im);
    if (printerMatch && printerMatch[1]) {
      const matchCandidate = printerMatch[1].trim();
      if (matchCandidate.length > 1 && !/^(?:yes|no|none|null|undefined|default)$/i.test(matchCandidate)) {
        posDevice = matchCandidate;
      }
    }
  }

  // Bar / Beverage Printer (if configured and ticket is bar/beverage KOT)
  const barPrinter = config.bar_printer_name || printers.bar || printers.beverage;
  if (barPrinter && isKitchen) {
    const isBarTicket = (job && (job.station === 'bar' || job.department === 'bar')) ||
      /(bar\s*kot|beverage|mocktail|cocktail|drinks?|juice|shake|coffee|tea)/i.test(content) ||
      (posDevice && /(?:bar|beverage)/i.test(posDevice));
    if (isBarTicket) {
      return { printerName: barPrinter, role: 'Bar / Beverage Printer' };
    }
  }

  // Delivery Printer (if configured and ticket is delivery)
  const deliveryPrinter = config.delivery_printer_name || printers.delivery;
  if (deliveryPrinter && isDelivery) {
    return { printerName: deliveryPrinter, role: 'Delivery Printer' };
  }

  // POS Device resolution with strict KOT vs Bill separation
  if (posDevice && typeof posDevice === 'string' && posDevice.trim().length > 0) {
    const rawDevice = posDevice.trim();
    if (rawDevice.toLowerCase() !== 'default') {
      const mappedPrinter = findPrinterInMap(printers, rawDevice);
      const isKitchenDevice = /(?:kitchen|kot|cook)/i.test(rawDevice);
      const isBillDevice = /(?:bill|billing|cash|counter|receipt)/i.test(rawDevice);

      if (isKitchen) {
        if (mappedPrinter) {
          return { printerName: mappedPrinter, role: isKitchenDevice ? `Kitchen Printer (${rawDevice})` : `Counter Printer (${rawDevice})` };
        }
        if (isKitchenDevice) {
          return { printerName: defaultKotTarget, role: `Kitchen Printer (${rawDevice})` };
        }
        return { printerName: defaultKotTarget, role: 'Kitchen (KOT) Printer' };
      }

      if (!isKitchen) {
        if (mappedPrinter && !isKitchenDevice) {
          return { printerName: mappedPrinter, role: `Billing Printer (${rawDevice})` };
        }
        if (isBillDevice) {
          return { printerName: mappedPrinter || defaultBillTarget, role: `Billing Printer (${rawDevice})` };
        }
        if (!isKitchenDevice && mappedPrinter) {
          return { printerName: mappedPrinter, role: `Billing Printer (${rawDevice})` };
        }
        return { printerName: defaultBillTarget, role: 'Billing Printer' };
      }
    }
  }

  // Route by ticket role (KOT vs Bill)
  if (isKitchen) {
    return { printerName: defaultKotTarget, role: 'Kitchen (KOT) Printer' };
  }

  return { printerName: defaultBillTarget, role: 'Billing Printer' };
}

// Persistent PowerShell print daemons keyed by normalized printer name.
// Eliminates per-job cold powershell.exe startup, script parsing, Add-Type/csc.exe
// compilation, and WinSpool cache lookups (cuts 8-10s customer prints to <1s).
const printDaemons = new Map();
let nextDaemonReqId = 1;

function normalizeDaemonKey(printerName) {
  const clean = (printerName || 'default').trim().toLowerCase();
  return clean || 'default';
}

function getPrintScriptPath() {
  return path.join(path.resolve('.'), 'raw-print.ps1');
}

function getOrCreatePrintDaemon(printerKey, scriptPath) {
  const existing = printDaemons.get(printerKey);
  if (existing && !existing.exited) {
    return existing;
  }

  const proc = spawn('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-WindowStyle',
    'Hidden',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '-Daemon'
  ], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  let stdoutBuf = '';
  let readyResolve = null;
  let readyReject = null;
  let readySettled = false;

  const readyPromise = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  // Prevent unhandled rejection if daemon fails during background pre-warm
  readyPromise.catch(() => {});

  const daemon = {
    key: printerKey,
    proc,
    exited: false,
    ready: false,
    readyPromise,
    pending: new Map(),
    readyTimer: null
  };

  daemon.readyTimer = setTimeout(() => {
    if (!readySettled) {
      readySettled = true;
      const err = new Error(`Print daemon [${printerKey}] startup timed out`);
      if (readyReject) readyReject(err);
      try { proc.kill(); } catch (e) {}
    }
  }, 20000);
  if (daemon.readyTimer.unref) daemon.readyTimer.unref();

  const cleanupDaemon = (reasonErr) => {
    if (daemon.exited) return;
    daemon.exited = true;
    if (daemon.readyTimer) {
      clearTimeout(daemon.readyTimer);
      daemon.readyTimer = null;
    }
    if (printDaemons.get(printerKey) === daemon) {
      printDaemons.delete(printerKey);
    }
    if (!readySettled) {
      readySettled = true;
      if (readyReject) readyReject(reasonErr);
    }
    for (const [, entry] of daemon.pending) {
      clearTimeout(entry.timer);
      entry.reject(reasonErr);
    }
    daemon.pending.clear();
  };

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    let nlIdx;
    while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nlIdx).replace(/^\uFEFF/, '').trim();
      stdoutBuf = stdoutBuf.slice(nlIdx + 1);
      if (!line) continue;
      let msg = null;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        continue;
      }
      if (msg.ready) {
        if (!readySettled) {
          readySettled = true;
          daemon.ready = true;
          if (daemon.readyTimer) {
            clearTimeout(daemon.readyTimer);
            daemon.readyTimer = null;
          }
          if (readyResolve) readyResolve(true);
        }
        continue;
      }
      if (msg.id !== undefined && daemon.pending.has(msg.id)) {
        const entry = daemon.pending.get(msg.id);
        daemon.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(true);
        } else {
          entry.reject(new Error(msg.error || 'Daemon print failed'));
        }
      }
    }
  });

  // Drain stderr continuously so the child pipe can never block
  if (proc.stderr) {
    proc.stderr.on('data', () => {});
  }

  proc.on('error', (err) => {
    cleanupDaemon(err);
  });

  proc.on('close', (code) => {
    cleanupDaemon(new Error(`Print daemon [${printerKey}] exited with code ${code}`));
  });

  printDaemons.set(printerKey, daemon);
  return daemon;
}

async function sendPrintJobToDaemon(printerToUse, scriptPath, payload) {
  const key = normalizeDaemonKey(printerToUse);
  const daemon = getOrCreatePrintDaemon(key, scriptPath);
  await daemon.readyPromise;
  if (daemon.exited || !daemon.proc || !daemon.proc.stdin || daemon.proc.stdin.destroyed) {
    throw new Error(`Print daemon [${key}] is not available`);
  }

  const id = nextDaemonReqId++;
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      daemon.pending.delete(id);
      const err = new Error(`Print daemon [${key}] timed out after 20s`);
      try { daemon.proc.kill(); } catch (e) {}
      reject(err);
    }, 20000);
    if (timer.unref) timer.unref();

    daemon.pending.set(id, { resolve, reject, timer });
    try {
      daemon.proc.stdin.write(JSON.stringify({ id, ...payload }) + '\n', 'utf8');
    } catch (writeErr) {
      daemon.pending.delete(id);
      clearTimeout(timer);
      reject(writeErr);
    }
  });
}

function detectNonDineInOrderType(content, contentData, job) {
  const candidates = [];
  if (job && job.job_type) candidates.push(String(job.job_type));
  if (job && job.order_type) candidates.push(String(job.order_type));
  if (contentData && typeof contentData === 'object') {
    if (contentData.order_type) candidates.push(String(contentData.order_type));
    if (contentData.type) candidates.push(String(contentData.type));
    if (contentData.order && typeof contentData.order === 'object' && contentData.order.order_type) {
      candidates.push(String(contentData.order.order_type));
    }
  }
  for (const c of candidates) {
    const t = getNonDineInOrderType(c);
    if (t) return t;
  }
  if (typeof content === 'string') {
    // Check explicit Table/Order Type/standalone header lines (avoid matching random item names)
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const tr = line.trim();
      if (!tr) continue;
      if (/^(?:order\s*type|type|table|zone)\s*[:.\-]\s*(.+)$/i.test(tr)) {
        const t = getNonDineInOrderType(tr);
        if (t) return t;
      }
      if (/^(?:take\s*away|takeaway|take\-away|parcel|delivery|home\s*delivery|pickup|pick\s*up|pick\-up)(?:\s*(?:order|kot|bill))?$/i.test(tr)) {
        const t = getNonDineInOrderType(tr);
        if (t) return t;
      }
    }
  }
  return null;
}

const deviceNameToPrinterIds = new Map();
let cachedInstalledPrinters = [];
let cachedInstalledPrintersTime = 0;

function getInstalledWindowsPrinters(force = false) {
  if (process.platform !== 'win32') return [];
  const ageMs = Date.now() - cachedInstalledPrintersTime;
  if (!force && cachedInstalledPrinters.length > 0 && ageMs < 60000) {
    return cachedInstalledPrinters;
  }
  try {
    const res = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
      '-Command', 'Add-Type -AssemblyName System.Drawing; [System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { $_ }'
    ], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
    if (res && res.status === 0 && res.stdout) {
      cachedInstalledPrinters = res.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      cachedInstalledPrintersTime = Date.now();
    }
  } catch (e) {}
  return cachedInstalledPrinters;
}

function findExactInstalledPrinter(name, installedPrinters) {
  const target = (name === undefined || name === null) ? '' : String(name).trim().toLowerCase();
  if (!target || !Array.isArray(installedPrinters)) return null;
  for (const p of installedPrinters) {
    if (String(p || '').trim().toLowerCase() === target) {
      return String(p).trim();
    }
  }
  return null;
}

function resolveTargetPrintersForJob(job, content, contentData, isKitchenTicket, overrideConfig = null, installedPrinters = null) {
  const cfg = overrideConfig || config || {};
  const installedList = Array.isArray(installedPrinters) ? installedPrinters : getInstalledWindowsPrinters();
  const nonDineInType = detectNonDineInOrderType(content, contentData, job);
  const ticketRole = isKitchenTicket
    ? (nonDineInType ? `Kitchen (${nonDineInType} KOT) Printer` : 'Kitchen (KOT) Printer')
    : (nonDineInType ? `Billing Printer (${nonDineInType})` : 'Billing Printer');

  // Top-level job fields ONLY (never use content_data.printer_name or receipt text for routing)
  const printerIdRaw = (job && job.printer_id !== undefined && job.printer_id !== null && String(job.printer_id).trim() !== '')
    ? String(job.printer_id).trim()
    : '';
  const deviceNameRaw = (job && job.device_name !== undefined && job.device_name !== null && String(job.device_name).trim() !== '')
    ? String(job.device_name).trim()
    : '';
  const printerLabel = (job && job.printer_name !== undefined && job.printer_name !== null && String(job.printer_name).trim() !== '')
    ? String(job.printer_name).trim()
    : '';

  const buildUnlinkedError = () => {
    const labelPart = printerLabel ? `"${printerLabel}"` : '"Unknown"';
    const details = [];
    if (printerIdRaw) details.push(`ID ${printerIdRaw}`);
    if (deviceNameRaw) details.push(`device "${deviceNameRaw}"`);
    return `No Windows printer linked to POS printer ${labelPart}${details.length ? ' (' + details.join(', ') + ')' : ''}.`;
  };

  // Step 1: Saved mapping from job.printer_id -> Windows printer (exact installed match)
  const printerMap = (cfg.printer_map && typeof cfg.printer_map === 'object') ? cfg.printer_map : null;
  if (printerIdRaw && printerMap && Object.prototype.hasOwnProperty.call(printerMap, printerIdRaw)) {
    const mappedName = String(printerMap[printerIdRaw] || '').trim();
    const matched = mappedName ? findExactInstalledPrinter(mappedName, installedList) : null;
    if (matched) {
      return {
        targetPrinters: [{ printerName: matched, role: ticketRole }],
        disabledByRule: false,
        failed: false,
        reason: 'mapping',
        errorMessage: null,
        nonDineInType
      };
    }
    // Mapped printer is missing/uninstalled -> go directly to step 4 (fail; never fall back)
    return {
      targetPrinters: [],
      disabledByRule: false,
      failed: true,
      reason: 'failed',
      errorMessage: buildUnlinkedError(),
      nonDineInType
    };
  }

  // Step 2: Exact match of job.device_name against installed Windows printers (trim, ignore case, no partial match)
  if (deviceNameRaw) {
    const matched = findExactInstalledPrinter(deviceNameRaw, installedList);
    if (matched) {
      const k = matched.toLowerCase();
      if (printerIdRaw) {
        if (!deviceNameToPrinterIds.has(k)) {
          deviceNameToPrinterIds.set(k, new Set());
        }
        const seenIds = deviceNameToPrinterIds.get(k);
        if (seenIds.size > 0 && !seenIds.has(printerIdRaw)) {
          console.warn(`[WARN] Multiple POS printer_ids (${Array.from(seenIds).join(', ')}, ${printerIdRaw}) resolved to the same Windows printer "${matched}" via device_name "${deviceNameRaw}". Add printer_map entries to separate them.`);
        }
        seenIds.add(printerIdRaw);
      }
      return {
        targetPrinters: [{ printerName: matched, role: ticketRole }],
        disabledByRule: false,
        failed: false,
        reason: 'device name',
        errorMessage: null,
        nonDineInType
      };
    }
  }

  // Step 4 (early): Job named a printer_id or device_name, but neither Step 1 nor Step 2 matched.
  // Never fall back to printing on all ticked printers when the job names a printer.
  if (printerIdRaw || deviceNameRaw) {
    return {
      targetPrinters: [],
      disabledByRule: false,
      failed: true,
      reason: 'failed',
      errorMessage: buildUnlinkedError(),
      nonDineInType
    };
  }

  // Step 3: No printer_id and no device_name -> use existing Bill / Dine KOT / T/P/D KOT tick boxes
  const targetPrinters = [];
  const addedTargets = new Set();
  const addTarget = (name, role) => {
    const clean = (name || '').trim();
    if (!clean) return;
    const k = clean.toLowerCase();
    if (addedTargets.has(k)) return;
    addedTargets.add(k);
    targetPrinters.push({ printerName: clean, role });
  };

  const hasExplicitRules = Array.isArray(cfg.bill_printers) || Array.isArray(cfg.kot_printers) || Array.isArray(cfg.non_dine_in_kot_printers);

  if (hasExplicitRules) {
    const billPrinters = Array.isArray(cfg.bill_printers) ? cfg.bill_printers.filter(Boolean) : [];
    const kotPrinters = Array.isArray(cfg.kot_printers) ? cfg.kot_printers.filter(Boolean) : [];
    const tpdKotPrinters = Array.isArray(cfg.non_dine_in_kot_printers) ? cfg.non_dine_in_kot_printers.filter(Boolean) : [];

    if (isKitchenTicket) {
      if (nonDineInType) {
        // Take Away / Parcel / Delivery / Pickup KOT -> ONLY printers enabled for T/P/D KOT
        if (tpdKotPrinters.length > 0) {
          for (const p of tpdKotPrinters) {
            addTarget(p, `Kitchen (${nonDineInType} KOT) Printer`);
          }
          return { targetPrinters, disabledByRule: false, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType };
        }
        return { targetPrinters: [], disabledByRule: true, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType };
      }
      // Dine-In KOT -> ONLY printers enabled for Dine-In KOT
      if (kotPrinters.length > 0) {
        for (const p of kotPrinters) {
          const isAlsoBill = billPrinters.some(b => String(b).trim().toLowerCase() === String(p).trim().toLowerCase());
          addTarget(p, isAlsoBill ? 'Counter / Dine-In KOT Printer' : 'Kitchen (Dine-In KOT) Printer');
        }
        return { targetPrinters, disabledByRule: false, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType: null };
      }
      return { targetPrinters: [], disabledByRule: true, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType: null };
    }

    // ALL Bills (Dine-In + Take Away / Parcel / Delivery / Pickup) -> ONLY Bill printers
    if (billPrinters.length > 0) {
      for (const p of billPrinters) {
        addTarget(p, nonDineInType ? `Billing Printer (${nonDineInType})` : 'Billing Printer');
      }
      return { targetPrinters, disabledByRule: false, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType };
    }
    return { targetPrinters: [], disabledByRule: true, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType };
  }

  // Legacy config compatibility (configs without bill_printers / kot_printers / non_dine_in_kot_printers)
  const resolved = resolvePrinterForJob(job, content, contentData);
  const primaryPrinter = resolved.printerName;
  if (primaryPrinter) {
    addTarget(primaryPrinter, resolved.role);
  }
  if (isKitchenTicket && cfg.kot_print_to_both === true) {
    if (cfg.kot_printer_name) {
      addTarget(cfg.kot_printer_name, 'Kitchen (KOT) Printer');
    }
    if (cfg.bill_printer_name) {
      addTarget(cfg.bill_printer_name, 'Counter / Bill Printer (KOT)');
    }
  }
  if (targetPrinters.length === 0) {
    addTarget(cfg.printer_name || 'default', isKitchenTicket ? 'Kitchen (KOT) Printer' : 'Billing Printer');
  }
  return { targetPrinters, disabledByRule: false, failed: false, reason: 'tick boxes', errorMessage: null, nonDineInType };
}

function prewarmPrintDaemons() {
  if (process.platform !== 'win32') return;
  const scriptPath = getPrintScriptPath();
  if (!fs.existsSync(scriptPath)) return;

  const candidates = [
    ...(Array.isArray(config.bill_printers) ? config.bill_printers : []),
    ...(Array.isArray(config.kot_printers) ? config.kot_printers : []),
    ...(Array.isArray(config.non_dine_in_kot_printers) ? config.non_dine_in_kot_printers : []),
    config.bill_printer_name,
    config.kot_printer_name,
    config.delivery_printer_name,
    config.bar_printer_name,
    config.printer_name
  ].filter(Boolean);

  const seen = new Set();
  if (candidates.length === 0) {
    seen.add('default');
  } else {
    for (const name of candidates) {
      seen.add(normalizeDaemonKey(name));
    }
  }

  for (const key of seen) {
    try {
      const daemon = getOrCreatePrintDaemon(key, scriptPath);
      daemon.readyPromise
        .then(() => console.log(`[INFO] Print daemon ready [${key}]`))
        .catch(() => {});
    } catch (e) {
      // Non-fatal: fallback will spawn on demand
    }
  }
}

function shutdownPrintDaemons(force = false) {
  for (const [, daemon] of printDaemons) {
    daemon.exited = true;
    if (daemon.readyTimer) {
      clearTimeout(daemon.readyTimer);
      daemon.readyTimer = null;
    }
    try {
      if (daemon.proc && daemon.proc.stdin && !daemon.proc.stdin.destroyed) {
        daemon.proc.stdin.write('{"shutdown":true}\n', 'utf8');
        daemon.proc.stdin.end();
      }
    } catch (e) {}
    if (force) {
      try { if (daemon.proc && !daemon.proc.killed) daemon.proc.kill(); } catch (e) {}
    } else if (daemon.proc) {
      const p = daemon.proc;
      const t = setTimeout(() => {
        try { if (!p.killed) p.kill(); } catch (e) {}
      }, 1500);
      if (t.unref) t.unref();
    }
  }
  printDaemons.clear();
}

function cleanLogVal(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();
}

function extractJobLogDetails(rawContent, formattedContent, isKitchenTicket, contentData, job) {
  const safeRaw = cleanLogVal((rawContent || '').replace(/\r?\n/g, '\n'));
  const fmtLines = String(formattedContent || '').split(/\r?\n/);
  const rawLines = String(rawContent || '').split(/\r?\n/);

  let refLabel = isKitchenTicket ? 'KOT' : 'Bill';
  let refNum = '';
  if (isKitchenTicket) {
    for (const line of fmtLines) {
      const m = line.match(/\b(?:KOT|Token)\s*(?:No\.?|#)?\s*[:.\-]?\s*([A-Za-z0-9\-\/]+)/i);
      if (m && /\d/.test(m[1])) { refNum = m[1]; break; }
    }
    if (!refNum && contentData) {
      refNum = cleanLogVal(contentData.kot_number || contentData.kot_no || contentData.token_number || contentData.token || '');
    }
    if (!refNum && job) {
      refNum = cleanLogVal(job.kot_number || job.token_number || '');
    }
  } else {
    for (const line of fmtLines) {
      const m = line.match(/\b(?:Bill|Invoice|Inv)\s*(?:No\.?|#)?\s*[:.\-]\s*([A-Za-z0-9\-\/]+)/i);
      if (m && /\d/.test(m[1])) { refNum = m[1]; break; }
    }
    if (!refNum && contentData) {
      refNum = cleanLogVal(contentData.bill_number || contentData.bill_no || contentData.invoice_no || '');
    }
    if (!refNum && job) {
      refNum = cleanLogVal(job.bill_number || job.bill_no || '');
    }
  }

  let tableFormatted = '';
  for (const line of fmtLines) {
    const m = line.match(/^\s*Table\s*[:.\-]\s*(.+)$/i);
    if (m) { tableFormatted = cleanLogVal(m[1]); break; }
  }
  if (!tableFormatted) {
    const orderType = getNonDineInOrderType(formattedContent, contentData, job);
    if (orderType) tableFormatted = cleanLogVal(orderType);
  }

  let tableRaw = '';
  for (const line of rawLines) {
    const m = line.match(/^\s*Table\s*[:.\-]\s*(.+)$/i);
    if (m) { tableRaw = cleanLogVal(m[1]); break; }
  }

  // Count distinct item lines between the column header separator and the next separator
  let itemCount = 0;
  let inItems = false;
  let sawHeader = false;
  for (const line of fmtLines) {
    const t = cleanLogVal(line);
    if (!t) continue;
    if (/^[-=_*]{4,}$/.test(t)) {
      if (inItems) break;
      if (sawHeader) inItems = true;
      continue;
    }
    if (!inItems && /\bItem\b/i.test(t) && /\bQty\b/i.test(t)) {
      sawHeader = true;
      continue;
    }
    if (inItems) {
      // Skip modifier/note lines and wrapped continuation lines without a trailing qty/amount
      if (/^[-*]/.test(t) || /^(?:Note|Remark|Cooking)/i.test(t)) continue;
      if (isKitchenTicket) {
        if (/^\s*\d+\s*x?\s+\S/i.test(t) || /\s+\d+\s*$/.test(t)) itemCount++;
      } else {
        if (/\s+\d+\s+[\d,.]+\s+[\d,.]+\s*$/.test(t)) itemCount++;
      }
    }
  }

  let totalQty = '';
  for (const line of fmtLines) {
    const m = line.match(/\b(?:Tot(?:al)?\s*Qty|Total\s*Items?)\s*[:.\-]?\s*(\d+(?:\.\d+)?)/i);
    if (m) { totalQty = m[1]; break; }
  }

  let grandTotal = '';
  if (!isKitchenTicket) {
    for (const line of fmtLines) {
      const m = line.match(/\bGrand\s*Total\s*[:.\-]?\s*(?:Rs\.?|INR)?\s*([\d,]+\.\d{2}|\d+)/i);
      if (m) { grandTotal = m[1]; break; }
    }
    if (!grandTotal) {
      for (const line of fmtLines) {
        if (/Sub\s*Total|S\.?\s*Total|Total\s*Qty/i.test(line)) continue;
        const m = line.match(/^\s*Total\s*[:.\-]?\s*(?:Rs\.?|INR)?\s*([\d,]+\.\d{2})/i);
        if (m) { grandTotal = m[1]; break; }
      }
    }
  }

  const parts = [];
  if (refNum) parts.push(`${refLabel}: ${refNum}`);
  if (tableFormatted) parts.push(`Table: ${tableFormatted}`);
  if (tableRaw && tableRaw.toLowerCase() !== tableFormatted.toLowerCase()) {
    parts.push(`RawTable: ${tableRaw}`);
  }
  if (itemCount > 0) parts.push(`Items: ${itemCount}`);
  if (totalQty) parts.push(`Qty: ${totalQty}`);
  if (grandTotal) parts.push(`Total: ${grandTotal}`);

  // Also grab KOT/Bill date-time if present
  for (const line of fmtLines) {
    const m = line.match(/^\s*Date\s*[:.\-]\s*(.+)$/i);
    if (m) {
      const dt = cleanLogVal(m[1]);
      if (dt) parts.push(`Date: ${dt}`);
      break;
    }
  }

  void safeRaw;
  return parts.join(' | ');
}

function hasPrintableContent(text) {
  if (!text || typeof text !== 'string') return false;
  // Strip BOM, whitespace, separator chars, and JSON empty wrappers
  const stripped = text
    .replace(/^\uFEFF/, '')
    .replace(/[-=_*\u2500-\u257F\u2014\u2013\s]/g, '')
    .replace(/^\{\s*\}$/, '')
    .trim();
  return stripped.length > 0;
}

let tempFileSeq = 0;

function getPrinterPaperSize(printerName) {
  const map = config && config.printer_paper_sizes;
  let raw = '';
  if (map && typeof map === 'object' && printerName) {
    const target = String(printerName).trim().toLowerCase();
    for (const [k, v] of Object.entries(map)) {
      if (String(k || '').trim().toLowerCase() === target) {
        raw = String(v || '').trim();
        break;
      }
    }
  }
  if (!raw && config && config.paper_size) {
    raw = String(config.paper_size).trim();
  }
  if (/^58/i.test(raw)) return '58mm';
  if (/^80/i.test(raw)) return '80mm';
  return '';
}

async function printLocally(jobId, content, completeAddress = '', targetPrinter = '', contentData = null, job = null) {
  const tStart = Date.now();
  const isKitchenTicket = (job && (job.job_type === 'kot' || job.job_type === 'kitchen')) || isKOT(content);
  const ticketLabel = isKitchenTicket ? 'KOT' : 'BILL';
  let printMode = 'os';
  let shouldAutoCut = false;
  let resolvedTarget = targetPrinter || '';
  try {
    const tempFile = path.join(os.tmpdir(), `print_${jobId}_${++tempFileSeq}_${Date.now()}.txt`);

    // 1. Sanitize all Unicode symbols into standard ASCII
    let cleanContent = sanitizeForThermalPrinter(content);
    const rawSanitized = cleanContent;

    // 2. Format to full 46-column width (0 margin, edge-to-edge stretching for 80mm roll)
    cleanContent = formatReceipt(cleanContent, 46, contentData, job);

    // Hard guard: NEVER create a temp file or send a blank/separator-only slip to the printer
    if (!hasPrintableContent(cleanContent)) {
      console.warn(`[WARN] Skipping blank ${ticketLabel} print (Job: ${jobId}, no printable content)`);
      return false;
    }

    // Log structured Bill/KOT details (clean ASCII, zero garbage)
    const detailSummary = extractJobLogDetails(rawSanitized, cleanContent, isKitchenTicket, contentData, job);
    console.log(`[INFO] ==================================================`);
    console.log(`[INFO] ${ticketLabel} Details | Job: ${jobId}${detailSummary ? ' | ' + detailSummary : ''} | Printer: ${resolvedTarget || config.printer_name || 'default'}`);

    // Write clean UTF-8 file with BOM (\uFEFF) for Windows PowerShell GDI printing
    fs.writeFileSync(tempFile, '\uFEFF' + cleanContent.trimEnd(), 'utf-8');

    console.log(`[INFO] Temp file: ${tempFile}`);

    // Detect platform and use appropriate printer command
    const platform = process.platform;

    if (platform === 'darwin') {
      // macOS
      const printerArg = targetPrinter ? `-d "${targetPrinter}"` : (config.printer_name ? `-d "${config.printer_name}"` : '');
      const command = `/usr/bin/lpr ${printerArg} "${tempFile}"`;
      console.log(`[INFO] Executing: ${command}`);
      execSync(command);
    } else if (platform === 'win32') {
      // Windows
      const scriptPath = getPrintScriptPath();

      // Use specific target printer if resolved, otherwise fallback appropriately by ticket type
      let printerToUse = targetPrinter;
      if (!printerToUse || printerToUse.toLowerCase() === 'default') {
        printerToUse = isKitchenTicket ? (config.kot_printer_name || config.printer_name || '') : (config.bill_printer_name || config.printer_name || '');
      }
      resolvedTarget = printerToUse || 'default';

      // Only send AutoCut raw command to dedicated kitchen printer that needs raw cut
      // (can be disabled via "disable_raw_cut": true if printer driver already auto-cuts and ejects a blank tail strip)
      const billList = Array.isArray(config.bill_printers) && config.bill_printers.length > 0
        ? config.bill_printers
        : (config.bill_printer_name ? [config.bill_printer_name] : []);
      const isBillPrinterTarget = printerToUse && billList.some(b =>
        String(b || '').trim().toLowerCase() === printerToUse.trim().toLowerCase()
      );
      shouldAutoCut = isKitchenTicket && !isBillPrinterTarget && config.disable_raw_cut !== true;

      // Restaurant name (prefer config.restaurant_name, then job/contentData payload)
      const restName = (config.restaurant_name && config.restaurant_name.trim()) ||
        (job && (job.restaurant_name || job.outlet_name || job.restaurant)) ||
        (contentData && (contentData.restaurant_name || contentData.outlet_name || contentData.restaurant || (contentData.order && (contentData.order.restaurant_name || contentData.order.outlet_name))));

      const paperSize = getPrinterPaperSize(printerToUse);
      const daemonPayload = {
        filePath: tempFile,
        printerName: printerToUse || '',
        fontFamily: 'Poppins',
        fontSize: 10.5,
        restaurantName: restName ? String(restName).trim() : '',
        instagramHandle: config.instagram_handle || '',
        customerAddress: completeAddress || '',
        billSlogan: (config.bill_slogan && String(config.bill_slogan).trim()) ? String(config.bill_slogan).trim() : '',
        logoPath: (config.logo_path && String(config.logo_path).trim()) ? String(config.logo_path).trim() : '',
        paperSize: paperSize,
        autoCut: Boolean(shouldAutoCut),
        isKOT: Boolean(isKitchenTicket)
      };

      console.log(`[INFO] Printing silently to ${printerToUse || 'default'}...`);

      let printedViaDaemon = false;
      try {
        await sendPrintJobToDaemon(printerToUse, scriptPath, daemonPayload);
        printedViaDaemon = true;
        printMode = 'daemon';
      } catch (daemonErr) {
        console.warn(`[WARN] Daemon print fallback (${daemonErr.message})`);
      }

      if (!printedViaDaemon) {
        printMode = 'fallback';
        const args = [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-FilePath',
          tempFile
        ];

        if (printerToUse) {
          args.push('-PrinterName', printerToUse);
        }
        if (isKitchenTicket) {
          args.push('-IsKOT');
          if (shouldAutoCut) {
            args.push('-AutoCut');
          }
        }
        if (daemonPayload.restaurantName) {
          args.push('-RestaurantName', daemonPayload.restaurantName);
        }
        if (daemonPayload.instagramHandle) {
          args.push('-InstagramHandle', daemonPayload.instagramHandle);
        }
        if (daemonPayload.customerAddress) {
          args.push('-CustomerAddress', daemonPayload.customerAddress);
        }
        if (daemonPayload.billSlogan) {
          args.push('-BillSlogan', daemonPayload.billSlogan);
        }
        if (daemonPayload.logoPath) {
          args.push('-LogoPath', daemonPayload.logoPath);
        }
        if (daemonPayload.paperSize) {
          args.push('-PaperSize', daemonPayload.paperSize);
        }

        await new Promise((resolve, reject) => {
          let settled = false;
          const child = spawn('powershell.exe', args, {
            windowsHide: true,
            stdio: 'ignore'
          });
          const fallbackTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              try {
                if (child.pid) {
                  spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
                }
              } catch (e) {}
              try { child.kill(); } catch (e) {}
              reject(new Error('Fallback PowerShell print timed out after 25s'));
            }
          }, 25000);
          if (fallbackTimer.unref) fallbackTimer.unref();

          child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(fallbackTimer);
            if (code === 0) resolve(true);
            else reject(new Error(`PowerShell printing failed with exit code ${code}`));
          });
          child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(fallbackTimer);
            reject(err);
          });
        });
      }
    } else {
      // Linux
      const printerArg = targetPrinter ? `-d "${targetPrinter}"` : (config.printer_name ? `-d "${config.printer_name}"` : '');
      const command = `lp ${printerArg} "${tempFile}"`;
      console.log(`[INFO] Executing: ${command}`);
      execSync(command);
    }

    const cutFlag = isKitchenTicket ? ` | AutoCut: ${shouldAutoCut ? 'yes' : 'no'}` : '';
    console.log(`[INFO] ${ticketLabel} Printed | Job: ${jobId} | Mode: ${printMode}${cutFlag} | Printer: ${resolvedTarget || 'default'} | Time: ${Date.now() - tStart}ms`);
    console.log(`[INFO] ==================================================`);
    setPrinterState(true);

    // Cleanup
    setTimeout(() => {
      try {
        fs.unlinkSync(tempFile);
      } catch (e) {
        // Ignore cleanup errors
      }
    }, 1500);

    return true;
  } catch (error) {
    console.error(`[ERROR] Print error: ${error.message}`);
    console.log(`[INFO] ==================================================`);
    setPrinterState(false, error.message);
    writeHeartbeat("healthy");
    return false;
  }
}


/**
 * Sanitize text for thermal printer (replaces all multi-byte Unicode symbols)
 */
function sanitizeForThermalPrinter(text) {
  if (!text) return '';
  return text
    // Replace ALL Unicode box-drawing lines, dashes, and bars with standard '-'
    .replace(/[\u2500-\u257F\u2010-\u2015—–─━═―‒⸺~_=]/g, '-')
    // Replace Rupee symbol with 'Rs. '
    .replace(/[\u20B9₹]/g, 'Rs. ')
    // Replace smart quotes with standard quotes
    .replace(/[\u2018\u2019‘’]/g, "'")
    .replace(/[\u201C\u201D“”]/g, '"')
    // Replace special whitespace with standard space
    .replace(/[\u00A0\u2000-\u200B\u3000]/g, ' ')
    // Replace bullet points
    .replace(/[\u2022\u25CF•●*]/g, '*')
    // Clean up non-printable control characters, PRESERVING Gujarati (\u0A80-\u0AFF) and all Unicode text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/**
 * Detect if content is a Kitchen Order Ticket (KOT)
 */
function isKOT(text) {
  if (!text || typeof text !== 'string') return false;
  if (/(?:kitchen\s*order|kot\s*#|kot\s*:|kot\s*-|\bkot\b|k\.o\.t|order\s*#.*kot|\bkitchen\b)/i.test(text)) {
    return true;
  }
  // Catch Pickup/Takeaway/Delivery kitchen tickets that omit the word "KOT" (no bill totals/prices/GST)
  const hasOrderOrToken = /\b(?:token\s*#|token\s*no\.?|token\s*:|order\s*#)\s*\d+/i.test(text);
  const hasBillMarkers = /\b(?:grand\s*total|sub\s*total|s\.?\s*total|tax\s*invoice|retail\s*invoice|gstin|bill\s*:|bill\s*no\.?|invoice|price\s+amount|cgst|sgst)\b/i.test(text);
  if (hasOrderOrToken && !hasBillMarkers) {
    return true;
  }
  return false;
}

// Persistent Table Cache & Mappings across Orders, Tokens, Bills, and Zones
const recentTablesByOrder = new Map();
const recentTablesByToken = new Map();
const recentTablesByItems = new Map();
const recentTablesByHall = new Map();
const TABLE_CACHE_FILE = path.join(GLOBAL_BRIDGE_DIR, '.recent_tables.json');

function isValidTableNumber(t) {
  if (!t || typeof t !== 'string') return false;
  const clean = t.trim();
  if (!clean || /^[Nn]$/i.test(clean) || /^(?:table|tab|null|undefined|none)$/i.test(clean)) return false;
  return /\d/.test(clean);
}

function loadRecentTables() {
  try {
    if (fs.existsSync(TABLE_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(TABLE_CACHE_FILE, 'utf-8'));
      if (data.byOrder) {
        for (const [k, v] of Object.entries(data.byOrder)) {
          if (v && isValidTableNumber(v.table)) recentTablesByOrder.set(k, v);
        }
      }
      if (data.byToken) {
        for (const [k, v] of Object.entries(data.byToken)) {
          if (v && isValidTableNumber(v.table)) recentTablesByToken.set(k, v);
        }
      }
      if (data.byItems) {
        for (const [k, v] of Object.entries(data.byItems)) {
          if (v && isValidTableNumber(v.table)) recentTablesByItems.set(k, v);
        }
      }
      if (data.byHall) {
        for (const [k, v] of Object.entries(data.byHall)) {
          if (v && isValidTableNumber(v.table)) recentTablesByHall.set(k, v);
        }
      }
    }
  } catch (e) { }
}

function saveRecentTables() {
  try {
    const data = {
      byOrder: Object.fromEntries(recentTablesByOrder),
      byToken: Object.fromEntries(recentTablesByToken),
      byItems: Object.fromEntries(recentTablesByItems),
      byHall: Object.fromEntries(recentTablesByHall)
    };
    fs.writeFileSync(TABLE_CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) { }
}

function rememberTable(hall, table, billNo = '', token = '', itemSig = '') {
  if (!isValidTableNumber(table)) return;
  const cleanTable = table.trim();
  const now = Date.now();

  if (hall && typeof hall === 'string' && hall.trim()) {
    const key = hall.trim().toLowerCase();
    recentTablesByHall.set(key, { table: cleanTable, timestamp: now });
  }
  if (billNo) {
    const key = String(billNo).trim().toLowerCase();
    if (key) {
      recentTablesByOrder.set(key, { hall: (hall || '').trim(), table: cleanTable, timestamp: now });
    }
  }
  if (token) {
    const cleanTok = String(token).replace(/\D/g, '');
    if (cleanTok) {
      recentTablesByToken.set(cleanTok, { hall: (hall || '').trim(), table: cleanTable, timestamp: now });
    }
  }
  if (itemSig && typeof itemSig === 'string' && itemSig.trim()) {
    const rawKey = itemSig.trim();
    recentTablesByItems.set(rawKey, { hall: (hall || '').trim(), table: cleanTable, timestamp: now });
    const compactKey = rawKey.replace(/[^a-z0-9:|]/g, '');
    if (compactKey) {
      recentTablesByItems.set('compact:' + compactKey, { hall: (hall || '').trim(), table: cleanTable, timestamp: now });
      const sortedKey = compactKey.split('|').filter(Boolean).sort().join('|');
      if (sortedKey && sortedKey !== compactKey) {
        recentTablesByItems.set('sorted:' + sortedKey, { hall: (hall || '').trim(), table: cleanTable, timestamp: now });
      }
    }
  }
  saveRecentTables();
}

function extractOrderItemsSignature(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const lines = rawText.split(/\r?\n/);
  const items = [];
  let nameBuffer = [];
  let inItems = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^(?:item\s+qty|qty\s+price)/i.test(trimmed)) {
      inItems = true;
      nameBuffer = [];
      continue;
    }

    // Stop when reaching footer / totals
    if (/^(?:tot(?:al)?\s*qty|sub\s*total|s\.?\s*total|grand\s*total|final\s*total|cgst|sgst|discount)/i.test(trimmed)) {
      nameBuffer = [];
      inItems = false;
      break;
    }

    // Skip separators and metadata lines
    if (/^[-=_*\u2500-\u257F\u2014\u2013]{3,}$/.test(trimmed)) {
      nameBuffer = [];
      continue;
    }
    if (/^(?:bill|date|table|zone|cashier|name|token|kot|kitchen|order\s*#|guests|server|waiter|time|type|ph|phone|address|gstin|lic)/i.test(trimmed) && trimmed.includes(':')) {
      nameBuffer = [];
      continue;
    }

    // KOT style: "1x Item Name"
    const kotMatch = trimmed.match(/^(\d+)\s*[xX]\s+(.+)$/);
    if (kotMatch) {
      items.push(`${kotMatch[2].trim().toLowerCase()}:${kotMatch[1].trim()}`);
      nameBuffer = [];
      continue;
    }

    // Bill style: "[Fragment] Qty Price Amount"
    const billMatch = trimmed.match(/^(?:(.+?)\s+)?(\d+)\s+([\d.,]+)\s+([\d.,]+)$/);
    if (billMatch && billMatch[2]) {
      const lastFrag = billMatch[1] ? billMatch[1].trim() : '';
      const qty = billMatch[2].trim();
      const parts = lastFrag ? [...nameBuffer, lastFrag] : [...nameBuffer];
      nameBuffer = [];

      let fullName = '';
      for (let p = 0; p < parts.length; p++) {
        const part = parts[p];
        if (p === 0) {
          fullName = part;
        } else if (fullName.endsWith(' ') || part.startsWith(' ')) {
          fullName += part;
        } else if (/^[\u0A81-\u0ACD\u0901-\u094D\u0300-\u036F]/.test(part) ||
                   (/\d$/.test(fullName) && /^\d/.test(part)) ||
                   (/[a-zA-Z\u0A80-\u0AFF\u0900-\u097F]$/.test(fullName) && /^[a-zA-Z\u0A80-\u0AFF\u0900-\u097F]/.test(part)) ||
                   (/[\-\/]$/.test(fullName) && /^\w/.test(part))) {
          fullName += part;
        } else {
          fullName += ' ' + part;
        }
      }
      fullName = fullName.replace(/\s+/g, ' ').trim().toLowerCase();
      if (fullName) {
        items.push(`${fullName}:${qty}`);
      }
      continue;
    }

    // Potential wrapped item fragment inside items section
    if (inItems && !trimmed.includes(':')) {
      nameBuffer.push(trimmed);
    }
  }

  return items.slice(0, 5).join('|');
}

function lookupRecentTable(hall = '', billNo = '', token = '', itemSig = '', maxAgeMs = 86400000) {
  const now = Date.now();

  const normalizeZoneForCompare = (z) => {
    if (!z || typeof z !== 'string') return '';
    return z.trim().toLowerCase().split('/')[0].replace(/\bnon[\s\-_]*ac\b/g, 'non ac').replace(/\s+/g, ' ').trim();
  };
  const hasNonAc = (z) => /\bnon[\s\-_]*ac\b/i.test(z || '');

  const isZoneCompatible = (entry) => {
    if (!entry || !isValidTableNumber(entry.table) || (now - entry.timestamp >= maxAgeMs)) return false;
    if (!hall || !entry.hall) return true;
    const hCur = normalizeZoneForCompare(hall);
    const hEnt = normalizeZoneForCompare(entry.hall);
    if (!hCur || !hEnt) return true;
    if (hasNonAc(hCur) !== hasNonAc(hEnt)) return false;
    return hCur === hEnt || hCur.startsWith(hEnt) || hEnt.startsWith(hCur);
  };

  // 1. Exact match by Bill / Order ID
  if (billNo) {
    const key = String(billNo).trim().toLowerCase();
    const entry = recentTablesByOrder.get(key);
    if (isZoneCompatible(entry)) {
      return entry;
    }
  }

  // 2. Exact match by Token number
  if (token) {
    const key = String(token).replace(/\D/g, '');
    if (key) {
      const entry = recentTablesByToken.get(key);
      if (isZoneCompatible(entry)) {
        return entry;
      }
    }
  }

  // 3. Exact match by item signature (or normalized / sorted signature for wrapped or reordered items)
  if (itemSig && typeof itemSig === 'string' && itemSig.trim()) {
    const rawKey = itemSig.trim();
    const compactClean = rawKey.replace(/[^a-z0-9:|]/g, '');
    let entry = recentTablesByItems.get(rawKey);
    if (!isZoneCompatible(entry)) {
      entry = recentTablesByItems.get('compact:' + compactClean);
      if (!isZoneCompatible(entry) && compactClean) {
        const sortedClean = compactClean.split('|').filter(Boolean).sort().join('|');
        entry = recentTablesByItems.get('sorted:' + sortedClean);
      }
    }
    if (isZoneCompatible(entry)) {
      return entry;
    }

    // 3b. Partial/subset KOT-to-Bill item overlap fallback within the SAME compatible zone (handles multi-KOT bills)
    if (compactClean && hall) {
      const billItems = new Set(
        compactClean.split('|').filter(Boolean).map(p => p.replace(/:\d+$/, ''))
      );
      if (billItems.size > 0) {
        const scoreByTable = new Map();
        for (const [k, cand] of recentTablesByItems.entries()) {
          if (!k.startsWith('compact:') || !isZoneCompatible(cand)) continue;
          const kotStr = k.slice('compact:'.length);
          const kotItems = kotStr.split('|').filter(Boolean).map(p => p.replace(/:\d+$/, ''));
          if (kotItems.length === 0) continue;
          let matchedCount = 0;
          for (const ki of kotItems) {
            if (billItems.has(ki)) matchedCount++;
          }
          if (matchedCount > 0 && matchedCount === kotItems.length) {
            const tKey = cand.table.trim().toLowerCase();
            const prev = scoreByTable.get(tKey) || { hall: cand.hall, table: cand.table, score: 0, timestamp: 0, items: new Set() };
            for (const ki of kotItems) {
              if (!prev.items.has(ki)) {
                prev.items.add(ki);
                prev.score += 1;
              }
            }
            if (cand.timestamp > prev.timestamp) prev.timestamp = cand.timestamp;
            scoreByTable.set(tKey, prev);
          }
        }
        const candidates = Array.from(scoreByTable.values()).sort((a, b) => (b.score - a.score) || (b.timestamp - a.timestamp));
        if (candidates.length === 1) {
          return { hall: candidates[0].hall, table: candidates[0].table, timestamp: candidates[0].timestamp };
        }
        if (candidates.length > 1 && candidates[0].score > candidates[1].score && candidates[0].score >= 2) {
          return { hall: candidates[0].hall, table: candidates[0].table, timestamp: candidates[0].timestamp };
        }
      }
    }
  }

  return null;
}

function getNonDineInOrderType(str) {
  if (!str || typeof str !== 'string') return null;
  const s = str.trim();
  if (/(?:^|[\s\-_/:])(?:take\s*away|takeaway|take\-away|takeout|take\s*out)\b/i.test(s)) {
    return 'Take Away';
  }
  if (/(?:^|[\s\-_/:])(?:home\s*delivery|delivery)\b/i.test(s)) {
    return 'Delivery';
  }
  if (/(?:^|[\s\-_/:])(?:parcel)\b/i.test(s)) {
    return 'Parcel';
  }
  if (/(?:^|[\s\-_/:])(?:pickup|pick\s*up|pick\-up)\b/i.test(s)) {
    return 'Pickup';
  }
  return null;
}

function formatTableDisplay(hall, table, originalRaw = '') {
  let text = (originalRaw || '').trim();

  // Check if this is a non-dine-in order (Take Away, Delivery, Parcel, Pickup)
  const nonDineIn = getNonDineInOrderType(text) || getNonDineInOrderType(hall) || getNonDineInOrderType(table);
  if (nonDineIn) {
    return nonDineIn;
  }

  // If originalRaw is empty, build from hall & table
  if (!text) {
    if (hall && table) {
      text = `${hall} / ${table}`;
    } else {
      text = table || hall || '';
    }
  }

  // Strip leading Table: / Zone: / Tab: / Zone/Table:
  text = text.replace(/^(?:Zone\/Table|Zone|Table|Tab|Table\s*No\.?)\s*[:.\-]?\s*/i, '').trim();

  if (!text) {
    if (hall && table) return `${hall} / ${table}`;
    return table || hall || '';
  }

  let zonePart = '';
  let tablePart = '';

  // 1. Check if there is an explicit "Table" or "Tab" keyword
  const tableKeywordMatch = text.match(/\b(?:Table|Tab|Table\s*No\.?)\b/i);
  if (tableKeywordMatch) {
    const idx = tableKeywordMatch.index;
    zonePart = text.slice(0, idx).trim();
    tablePart = text.slice(idx).trim();
    if (!zonePart && tablePart.includes('/')) {
      const slashIdx = tablePart.lastIndexOf('/');
      const leftSide = tablePart.slice(0, slashIdx).trim();
      const rightSide = tablePart.slice(slashIdx + 1).trim();
      if (/\d/.test(leftSide) && rightSide && !/\d/.test(rightSide)) {
        zonePart = rightSide;
        tablePart = leftSide;
      }
    }
  } else if (text.includes('/')) {
    // Split by last slash if no "Table" keyword
    const lastSlashIdx = text.lastIndexOf('/');
    zonePart = text.slice(0, lastSlashIdx).trim();
    tablePart = text.slice(lastSlashIdx + 1).trim();
  } else if (text.includes(' - ')) {
    const lastDashIdx = text.lastIndexOf(' - ');
    zonePart = text.slice(0, lastDashIdx).trim();
    tablePart = text.slice(lastDashIdx + 3).trim();
  } else {
    // Check if ends with a number (e.g., "Garden Area 2")
    const numEndMatch = text.match(/^(.*?)[\s\-_]+(\d+[A-Za-z]?)$/);
    if (numEndMatch && numEndMatch[1].trim()) {
      zonePart = numEndMatch[1].trim();
      tablePart = numEndMatch[2].trim();
    } else if (/\d/.test(text)) {
      tablePart = text;
    } else {
      zonePart = text;
      tablePart = '';
    }
  }

  // Handle reversed zone-second format like "4 / Non AC" or "Table 4 - Non AC"
  if (zonePart && tablePart && /\d/.test(zonePart) && !/\d/.test(tablePart) && !/^(?:table|tab|null|undefined|none|[Nn])$/i.test(tablePart)) {
    const tmpZ = tablePart;
    tablePart = zonePart;
    zonePart = tmpZ;
  }

  // If zonePart was empty but hall was passed
  if (!zonePart && hall) {
    zonePart = hall.trim();
  }
  // If tablePart was empty but table was passed
  if (!tablePart && table) {
    tablePart = table.trim();
  }

  // Clean zonePart: strip trailing/leading slashes, dashes, colons, and stray trailing 'T'/'t' from split 'Table'
  zonePart = zonePart.replace(/^[\s\/\-_:]+|[\s\/\-_:]+$/g, '').trim();
  zonePart = zonePart.replace(/\s+[Tt]$/, '').trim();

  // If tablePart has no digits and is prefix/substring of zonePart or literal 'n'/'N', discard it
  if (tablePart && !/\d/.test(tablePart)) {
    const tpLow = tablePart.toLowerCase();
    const zpLow = zonePart.toLowerCase();
    if (zpLow.startsWith(tpLow) || zpLow.includes(tpLow) || /^[Nn]$/i.test(tablePart) || /^(?:table|tab|null|undefined|none)$/i.test(tablePart)) {
      tablePart = '';
    }
  }

  // Deduplicate repeated zone names
  if (zonePart) {
    const subParts = zonePart.split(/\s*[\/\-]\s*/).map(p => p.trim()).filter(Boolean);
    if (subParts.length > 1) {
      const first = subParts[0].toLowerCase();
      const allSame = subParts.every(p => p.toLowerCase() === first);
      if (allSame) {
        zonePart = subParts[0];
      } else {
        const unique = [];
        const isInitialAbbrev = (shortStr, fullStr) => {
          const sLow = (shortStr || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          if (!sLow || sLow.length > 4 || sLow.length >= (fullStr || '').length) return false;
          const initials = (fullStr || '').trim().split(/\s+/).map(w => (w[0] || '')).join('').toLowerCase();
          return Boolean(initials && initials === sLow);
        };
        for (const s of subParts) {
          const isSub = subParts.some(other => other.length > s.length && (other.toLowerCase().includes(s.toLowerCase()) || isInitialAbbrev(s, other)));
          if (!isSub && !unique.some(u => u.toLowerCase() === s.toLowerCase())) {
            unique.push(s);
          }
        }
        zonePart = unique.length > 0 ? unique.join(' ') : subParts[0];
      }
    }

    // Handle repeated phrases like "Garden Area Garden Area"
    zonePart = zonePart.replace(/\b(.+?)\s+\1\b/gi, '$1').trim();
    zonePart = zonePart.replace(/^(.+?)\s+\1$/i, '$1').trim();

    const words = zonePart.split(/\s+/);
    if (words.length >= 2 && words.length % 2 === 0) {
      const half = words.length / 2;
      const firstHalf = words.slice(0, half).join(' ');
      const secondHalf = words.slice(half).join(' ');
      if (firstHalf.toLowerCase() === secondHalf.toLowerCase()) {
        zonePart = firstHalf;
      }
    }
    const finalWords = zonePart.split(/\s+/).filter(Boolean);
    if (finalWords.length >= 3) {
      const lead = finalWords[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      const rest = finalWords.slice(1);
      const restInit = rest.map(w => (w[0] || '')).join('').toLowerCase();
      if (lead && lead === restInit) {
        zonePart = rest.join(' ');
      }
    }
  }

  // Also check if tablePart contains the zone name or first word of zone
  if (zonePart && tablePart) {
    const escZone = zonePart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regexZoneInTable = new RegExp(`^${escZone}\\s*[\\/\\-_]?\\s*`, 'i');
    tablePart = tablePart.replace(regexZoneInTable, '').trim();
    const zoneWords = zonePart.split(/\s+/).filter(Boolean);
    if (zoneWords.length > 0) {
      const firstWord = zoneWords[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      tablePart = tablePart.replace(new RegExp(`^${firstWord}\\s*[\\/\\-_]?\\s*`, 'i'), '').trim();
    }
  }

  // Format tablePart as "Table - N" (where N is the actual table number)
  let tableNum = '';
  const cleanedTablePart = tablePart.replace(/^(?:Table|Tab|T\s*able|able|ble)\s*[-#:]?\s*/i, '').trim();
  const tMatch = cleanedTablePart.match(/(\d+[A-Za-z]?)$/);
  if (tMatch && tMatch[1]) {
    tableNum = tMatch[1].trim();
  } else if (/\d/.test(cleanedTablePart)) {
    tableNum = cleanedTablePart;
  }

  // Strict check: solitary 'N' or 'n' or non-digit is NOT a valid table number
  if (/^[Nn]$/i.test(tableNum) || !/\d/.test(tableNum)) {
    tableNum = '';
  }

  let formattedTable = '';
  if (tableNum) {
    const digitsOnly = tableNum.replace(/^(?:Table|Tab)\s*[-#:]?\s*/i, '').trim();
    formattedTable = `Table - ${digitsOnly || tableNum}`;
  } else if (tablePart && /\d/.test(tablePart)) {
    formattedTable = tablePart;
  }

  // If formattedTable is still empty but a valid table was passed, use it
  if (!formattedTable && table && isValidTableNumber(table)) {
    const digitsOnly = table.replace(/^(?:Table|Tab)\s*[-#:]?\s*/i, '').trim();
    formattedTable = `Table - ${digitsOnly || table}`;
  }

  // Normalize AC / Non-AC casing cleanly (e.g. "Non Ac" -> "Non AC", "ac" -> "AC")
  if (zonePart) {
    zonePart = zonePart
      .replace(/\bnon[\s\-_]*ac\b/gi, 'Non AC')
      .replace(/\bac\b/gi, 'AC')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // If zonePart exists, format as "Zone Name / Table - N"
  if (zonePart && formattedTable) {
    return `${zonePart} / ${formattedTable}`;
  }
  if (formattedTable) {
    return formattedTable;
  }
  return zonePart;
}

function parseSingleTableString(existingText) {
  let hall = '';
  let table = '';
  if (!existingText || typeof existingText !== 'string') return { hall, table };

  const specialType = getNonDineInOrderType(existingText);
  if (specialType) {
    return { hall: specialType, table: '' };
  }

  let raw = existingText.replace(/^(?:Zone\/Table|Zone|Table|Tab|Table\s*No\.?)\s*[:.\-]?\s*/i, '').trim();
  if (!raw) return { hall, table };

  const tableKeywordMatch = raw.match(/\b(?:Table|Tab|Table\s*No\.?)\b/i);
  if (tableKeywordMatch) {
    const idx = tableKeywordMatch.index;
    hall = raw.slice(0, idx).trim();
    table = raw.slice(idx).trim();
    if (!hall && table.includes('/')) {
      const slashIdx = table.lastIndexOf('/');
      const leftSide = table.slice(0, slashIdx).trim();
      const rightSide = table.slice(slashIdx + 1).trim();
      if (/\d/.test(leftSide) && rightSide && !/\d/.test(rightSide)) {
        hall = rightSide;
        table = leftSide;
      }
    }
  } else if (raw.includes('/')) {
    const lastSlashIdx = raw.lastIndexOf('/');
    hall = raw.slice(0, lastSlashIdx).trim();
    table = raw.slice(lastSlashIdx + 1).trim();
  } else if (raw.includes(' - ')) {
    const lastDashIdx = raw.lastIndexOf(' - ');
    hall = raw.slice(0, lastDashIdx).trim();
    table = raw.slice(lastDashIdx + 3).trim();
  } else {
    const numEndMatch = raw.match(/^(.*?)[\s\-_]+(\d+[A-Za-z]?)$/);
    if (numEndMatch && numEndMatch[1].trim()) {
      hall = numEndMatch[1].trim();
      table = numEndMatch[2].trim();
    } else if (/\d/.test(raw) || /table/i.test(raw)) {
      table = raw;
    } else {
      hall = raw;
    }
  }

  if (hall && table && /\d/.test(hall) && !/\d/.test(table) && !/^(?:table|tab|null|undefined|none|[Nn])$/i.test(table)) {
    const tmpH = table;
    table = hall;
    hall = tmpH;
  }

  hall = hall.replace(/^[\s\/\-_:]+|[\s\/\-_:]+$/g, '').trim();
  table = table.replace(/^[\s\/\-_:]+|[\s\/\-_:]+$/g, '').trim();

  // If table has no digits and is a fragment or prefix of hall, discard it!
  if (table && !/\d/.test(table)) {
    const tLower = table.toLowerCase();
    const hLower = hall.toLowerCase();
    if (hLower.startsWith(tLower) || hLower.includes(tLower) || /^[Nn]$/i.test(table) || /^(?:table|tab|null|undefined|none)$/i.test(table)) {
      table = '';
    }
  }

  if (/^(?:table\s*[-#:]?\s*)?[Nn]$/i.test(table)) {
    table = '';
  }

  return { hall, table };
}

function extractStructuredTableDetails(contentData, job, existingText = '') {
  let hall = '';
  let table = '';

  if (existingText && typeof existingText === 'string') {
    if (existingText.includes('\n')) {
      const lines = existingText.split('\n');
      for (let li = 0; li < lines.length; li++) {
        const trimmed = lines[li].trim();
        if (!trimmed) continue;
        const mergeWrappedTableNext = (baseVal) => {
          if (li + 1 < lines.length) {
            const nxt = lines[li + 1].trim();
            if (nxt && !nxt.includes(':') && !/^\d+\s*[xX]\s+/.test(nxt) && /^(?:Table|Tab|able|ble|le|e|[-#\/])?\s*[-#:]?\s*\d+[A-Za-z]?$/i.test(nxt)) {
              const endsWithLetter = /[A-Za-z]$/.test(baseVal);
              const startsLower = /^[a-z]/.test(nxt);
              li++;
              return (baseVal + (endsWithLetter && startsLower ? '' : ' ') + nxt).trim();
            }
          }
          return baseVal;
        };
        const ztMatch = trimmed.match(/^(?:Zone\/Table|Table\s*&\s*Zone|Zone\s*&\s*Table)\s*[:.\-]?\s*(.*)$/i);
        if (ztMatch && ztMatch[1]) {
          const parsed = parseSingleTableString(mergeWrappedTableNext(ztMatch[1]));
          if (parsed.hall && (!hall || parsed.hall.length > hall.length)) hall = parsed.hall;
          if (parsed.table && !table) table = parsed.table;
          continue;
        }
        const zMatch = trimmed.match(/^(?:Zone|Hall|Area|Section)\s*[:.\-]?\s*(.*)$/i);
        if (zMatch && zMatch[1]) {
          const valZ = mergeWrappedTableNext(zMatch[1]);
          const parsed = parseSingleTableString(valZ);
          if (parsed.hall && (!hall || parsed.hall.length > hall.length)) hall = parsed.hall;
          else if (valZ.trim() && (!hall || valZ.trim().length > hall.length)) hall = valZ.trim();
          continue;
        }
        const tMatch = trimmed.match(/^(?:Table|Tab|Table\s*No\.?)\s*[:.\-]?\s*(.*)$/i);
        if (tMatch && tMatch[1]) {
          const parsed = parseSingleTableString(mergeWrappedTableNext(tMatch[1]));
          if (parsed.hall && (!hall || parsed.hall.length > hall.length)) hall = parsed.hall;
          if (parsed.table && !table) table = parsed.table;
          continue;
        }
        if (!trimmed.includes(':') && !/^\d+\s*[xX]\s+/.test(trimmed) && (
          /^(?:.*?[\/\-]\s*.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?|.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?)$/i.test(trimmed) ||
          /^(?:Non[\s\-_]*AC|AC|Main\s*Hall|Hall|Outdoor|Garden(?:\s*Area)?|Compound(?:\s*Area)?|VIP|Terrace|Roof)\s*[\/\-]\s*(?:Table\s*[-#:]?\s*)?\d+[A-Za-z]?$/i.test(trimmed)
        )) {
          const parsed = parseSingleTableString(trimmed);
          if (parsed.hall && (!hall || parsed.hall.length > hall.length)) hall = parsed.hall;
          if (parsed.table && !table) table = parsed.table;
          continue;
        }
      }
    } else {
      const parsed = parseSingleTableString(existingText);
      if (parsed.hall) hall = parsed.hall;
      if (parsed.table) table = parsed.table;
    }
  }

  function search(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return;

    // 1. Direct table number / table name keys
    const numKeys = [
      'table_name', 'tableName', 'table_number', 'table_no', 'tableNo', 'tableNumber',
      'tableno', 'tablenumber', 'dining_table_name', 'dining_table_no', 'dining_table_number',
      'table_num', 'tableNum', 'table_code', 'table_title', 'tab_name', 'table_str'
    ];

    for (let k of numKeys) {
      if (obj[k] !== undefined && obj[k] !== null) {
        let s = String(obj[k]).trim();
        if (s.length > 0 && !/^(?:null|undefined|NaN)$/i.test(s)) {
          if (/\d/.test(s) || /table/i.test(s)) {
            table = table || s;
          } else if (!hall) {
            hall = s;
          }
        }
      }
    }

    // 2. Table object or string
    if (obj.table !== undefined && obj.table !== null) {
      let val = obj.table;
      if (typeof val === 'object' && val !== null) {
        if (val.table_name) table = table || String(val.table_name).trim();
        else if (val.table_number) table = table || String(val.table_number).trim();
        else if (val.table_no) table = table || String(val.table_no).trim();
        else if (val.name && (/\d/.test(String(val.name)) || /table/i.test(String(val.name)))) {
          table = table || String(val.name).trim();
        } else if (val.number) table = table || String(val.number).trim();
        else if (val.name && !hall) {
          hall = String(val.name).trim();
        }
        if (val.area_name || val.zone_name || val.section_name) {
          const s = String(val.area_name || val.zone_name || val.section_name).trim();
          if (!hall || s.length > hall.length) hall = s;
        }
        if (val.area && typeof val.area === 'object' && val.area.name) {
          const s = String(val.area.name).trim();
          if (!hall || s.length > hall.length) hall = s;
        }
        if (val.zone && typeof val.zone === 'object' && val.zone.name) {
          const s = String(val.zone.name).trim();
          if (!hall || s.length > hall.length) hall = s;
        }
      } else {
        let s = String(val).trim();
        if (s.length > 0 && !/^(?:null|undefined|NaN)$/i.test(s)) {
          if (/\d/.test(s) || /table/i.test(s)) {
            table = table || s;
          } else if (!hall) {
            hall = s;
          }
        }
      }
    }

    // 3. Dining table object or string
    if (obj.dining_table !== undefined && obj.dining_table !== null) {
      let val = obj.dining_table;
      if (typeof val === 'object' && val !== null) {
        if (val.table_name) table = table || String(val.table_name).trim();
        else if (val.name && (/\d/.test(String(val.name)) || /table/i.test(String(val.name)))) {
          table = table || String(val.name).trim();
        } else if (val.table_number) table = table || String(val.table_number).trim();
        else if (val.table_no) table = table || String(val.table_no).trim();
        else if (val.number) table = table || String(val.number).trim();
      } else {
        let s = String(val).trim();
        if (/\d/.test(s) || /table/i.test(s)) table = table || s;
      }
    }

    // 4. Tables array
    if (Array.isArray(obj.tables) && obj.tables.length > 0) {
      let t0 = obj.tables[0];
      if (typeof t0 === 'object' && t0 !== null) {
        if (t0.table_name) table = table || String(t0.table_name).trim();
        else if (t0.name && /\d/.test(String(t0.name))) table = table || String(t0.name).trim();
        else if (t0.table_number) table = table || String(t0.table_number).trim();
        else if (t0.table_no) table = table || String(t0.table_no).trim();
        else if (t0.number) table = table || String(t0.number).trim();
      } else if (typeof t0 === 'string' || typeof t0 === 'number') {
        table = table || String(t0).trim();
      }
    }

    // 5. Hall / Area / Zone keys
    const hallKeys = ['zone_name', 'area_name', 'section_name', 'hall_name', 'zoneName', 'areaName', 'sectionName', 'hallName', 'zone_title', 'zone', 'area', 'section', 'hall'];
    for (let hk of hallKeys) {
      if (obj[hk]) {
        if (typeof obj[hk] === 'string' && obj[hk].trim().length > 0) {
          let s = obj[hk].trim();
          if (!/^(?:yes|no|none|null|undefined)$/i.test(s)) {
            if (!hall || s.length > hall.length) {
              hall = s;
            }
          }
        } else if (typeof obj[hk] === 'object' && obj[hk] !== null && obj[hk].name) {
          let s = String(obj[hk].name).trim();
          if (!hall || s.length > hall.length) {
            hall = s;
          }
        }
      }
    }

    // 6. Recurse
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'object' && value !== null && key !== 'content') {
        search(value, depth + 1);
      }
    }
  }

  if (contentData) search(contentData);
  if (job) search(job);

  let billNo = '';
  if (contentData && (contentData.bill_no || contentData.bill_number || contentData.invoice_no)) {
    billNo = String(contentData.bill_no || contentData.bill_number || contentData.invoice_no).trim();
  }
  if (!billNo && job && (job.bill_no || job.order_id)) {
    billNo = String(job.bill_no || job.order_id).trim();
  }
  if (!billNo && existingText) {
    const bm = existingText.match(/(?:^|\n)\s*(?:bill(?:\s*no\.?)?|inv(?:oice)?(?:\s*no\.?)?)\s*[:#]\s*([0-9a-zA-Z_\-]+)/i);
    if (bm) billNo = bm[1].trim();
  }

  let tokenNo = '';
  if (contentData && (contentData.token || contentData.token_no || contentData.token_id)) {
    tokenNo = String(contentData.token || contentData.token_no || contentData.token_id).replace(/\D/g, '').trim();
  }
  if (!tokenNo && existingText) {
    const tm = existingText.match(/token\s*[:#]?\s*#?(\d+)/i);
    if (tm) tokenNo = tm[1].trim();
  }

  let itemSig = extractOrderItemsSignature(existingText);

  // If table is invalid, missing, or truncated by 28-col POS formatting, recover safely from recent KOT/Order (max 2 hours, zone-compatible)
  if (!isValidTableNumber(table)) {
    table = '';
    const TWO_HOURS = 2 * 60 * 60 * 1000;
    const lookedUp = lookupRecentTable(hall, billNo, tokenNo, itemSig, TWO_HOURS);
    if (lookedUp && lookedUp.table && isValidTableNumber(lookedUp.table)) {
      table = lookedUp.table;
    }
  }

  if (hall && !table) {
    if (typeof config !== 'undefined' && config && config.table_by_zone && config.table_by_zone[hall]) {
      table = config.table_by_zone[hall];
    }
  }

  // Remember valid table across order, token, and zone mappings
  if (hall && table && isValidTableNumber(table)) {
    rememberTable(hall, table, billNo, tokenNo, itemSig);
  }

  return { hall, table };
}

function extractServiceChargeInfo(contentData, job, config = null, rawText = '') {
  let enabled = false;
  let percent = 0;
  let amount = 0;
  let customLabel = '';

  if (rawText && typeof rawText === 'string') {
    const scMatch = rawText.match(/^(?:service\s*charge(?:\s*\([^)]+\))?)\s*:?\s*(.*)$/im);
    if (scMatch) {
      const rest = scMatch[1].trim();
      if (/disabled|none|off|no\b/i.test(rest) || /^([A-Za-z.\s]*\s*)?0+(\.0+)?$/.test(rest.replace(/^Rs\.?\s*/i, ''))) {
        return { enabled: false, percent: 0, amount: 0, customLabel: '' };
      }
      const pctMatch = scMatch[0].match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) {
        percent = parseFloat(pctMatch[1]);
      }
      const amtMatch = rest.match(/Rs\.?\s*([\d,]+\.?\d*)/i) || rest.match(/([\d,]+\.\d{2})/);
      if (amtMatch) {
        amount = parseFloat(amtMatch[1].replace(/,/g, ''));
      }
      enabled = (percent > 0 || amount > 0);
      if (enabled) {
        const lblMatch = scMatch[0].match(/^(Service\s*Charge(?:\s*\([^)]+\))?)\s*:/i);
        if (lblMatch) customLabel = lblMatch[1].trim() + ':';
      }
    }
  }

  function search(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return;

    if (obj.is_service_charge !== undefined) {
      if (obj.is_service_charge === true || obj.is_service_charge === 1 || obj.is_service_charge === '1') {
        enabled = true;
      } else if (obj.is_service_charge === false || obj.is_service_charge === 0 || obj.is_service_charge === '0') {
        enabled = false;
        return;
      }
    }

    if (obj.service_charge_enabled !== undefined) {
      if (obj.service_charge_enabled === true || obj.service_charge_enabled === 1 || obj.service_charge_enabled === '1') {
        enabled = true;
      } else if (obj.service_charge_enabled === false || obj.service_charge_enabled === 0) {
        enabled = false;
        return;
      }
    }

    const pctKeys = [
      'service_charge_percent', 'service_charge_percentage', 'service_charge_rate',
      'service_charge_pct', 'serviceChargePercent', 'serviceChargeRate', 'sc_percent', 'sc_pct'
    ];
    for (let k of pctKeys) {
      if (obj[k] !== undefined && obj[k] !== null) {
        let p = parseFloat(obj[k]);
        if (!isNaN(p) && p > 0) {
          percent = percent || p;
          enabled = true;
        }
      }
    }

    const amtKeys = [
      'service_charge_amount', 'service_charge_amt', 'service_charge_total',
      'serviceChargeAmount', 'sc_amount', 'sc_amt'
    ];
    for (let k of amtKeys) {
      if (obj[k] !== undefined && obj[k] !== null) {
        let a = parseFloat(obj[k]);
        if (!isNaN(a) && a > 0) {
          amount = amount || a;
          enabled = true;
        }
      }
    }

    if (obj.service_charge !== undefined && obj.service_charge !== null) {
      if (typeof obj.service_charge === 'object') {
        if (obj.service_charge.enabled !== undefined) enabled = !!obj.service_charge.enabled;
        if (obj.service_charge.rate || obj.service_charge.percent) {
          percent = percent || parseFloat(obj.service_charge.rate || obj.service_charge.percent);
          enabled = true;
        }
        if (obj.service_charge.amount) {
          amount = amount || parseFloat(obj.service_charge.amount);
          enabled = true;
        }
      } else if (typeof obj.service_charge === 'number' || typeof obj.service_charge === 'string') {
        let val = parseFloat(obj.service_charge);
        if (!isNaN(val) && val > 0) {
          enabled = true;
          if (!percent && val <= 30) percent = val;
          else if (!amount) amount = val;
        }
      } else if (obj.service_charge === true) {
        enabled = true;
      }
    }

    if (obj.serviceCharge !== undefined && obj.serviceCharge !== null) {
      let val = parseFloat(obj.serviceCharge);
      if (!isNaN(val) && val > 0) {
        enabled = true;
        if (!percent && val <= 30) percent = val;
        else if (!amount) amount = val;
      }
    }

    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'object' && value !== null && key !== 'content') {
        search(value, depth + 1);
      }
    }
  }

  if (contentData) search(contentData);
  if (job) search(job);

  // Strictly require positive percent or positive amount to be enabled
  if (percent <= 0 && amount <= 0) {
    enabled = false;
  }

  return { enabled, percent, amount, customLabel };
}

/**
 * Extract structured combo items and item notes from contentData or job if present
 */
function extractStructuredComboMap(contentData, job) {
  const comboMap = new Map();

  function inspectItemsArray(arr) {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const rawName = item.name || item.item_name || item.title || item.product_name || '';
      if (!rawName) continue;
      const normKey = rawName.trim().toLowerCase();

      const subList = [];
      const rawSub = item.combo_items || item.comboItems || item.combo_products || item.comboProducts ||
                     item.sub_items || item.subItems || item.child_items || item.childItems ||
                     item.components || item.package_items || item.bundle_items || item.included_items;

      if (Array.isArray(rawSub)) {
        for (const sub of rawSub) {
          if (!sub) continue;
          if (typeof sub === 'string') {
            const m = sub.match(/^(\d+)\s*[xX]\s*(.+)$/);
            if (m) subList.push({ qty: m[1], name: m[2].trim() });
            else subList.push({ qty: '1', name: sub.trim() });
          } else if (typeof sub === 'object') {
            const sName = sub.name || sub.item_name || sub.title || sub.product_name || '';
            const sQty = String(sub.qty || sub.quantity || sub.count || 1);
            if (sName) subList.push({ qty: sQty, name: sName.trim() });
          }
        }
      }

      const rawNote = item.notes || item.note || item.item_note || item.item_notes ||
                      item.instruction || item.instructions || item.special_instruction ||
                      item.special_instructions || item.comment || item.comments ||
                      item.remark || item.remarks || item.customization_note || '';
      const noteStr = typeof rawNote === 'string' ? rawNote.trim() : '';

      if (subList.length > 0 || noteStr) {
        comboMap.set(normKey, { comboItems: subList, note: noteStr });
      }
    }
  }

  function search(obj, depth = 0) {
    if (!obj || depth > 5) return;
    if (typeof obj === 'object') {
      if (Array.isArray(obj.items)) inspectItemsArray(obj.items);
      if (Array.isArray(obj.order_items)) inspectItemsArray(obj.order_items);
      if (Array.isArray(obj.kot_items)) inspectItemsArray(obj.kot_items);
      if (Array.isArray(obj.products)) inspectItemsArray(obj.products);
      if (obj.order && typeof obj.order === 'object') search(obj.order, depth + 1);
      if (obj.content_data && typeof obj.content_data === 'object') search(obj.content_data, depth + 1);
    }
  }

  if (contentData) search(contentData);
  if (job) search(job);

  return comboMap;
}

/**
 * Format KOT (Kitchen Order Ticket) exactly matching required layout
 */
function formatKOT(text, targetWidth = 46, contentData = null, job = null) {
  const isDelivery = /\bdelivery\b/i.test(text);
  const rawLines = text.split('\n');
  const processedLines = [];
  let customerPhone = '';
  let customerAddress = '';
  let collectingAddress = false;
  let hasPrintedTable = false;
  let hasPrintedOrderType = false;
  const comboMap = extractStructuredComboMap(contentData, job);
  const ticketTableDetails = extractStructuredTableDetails(contentData, job, text);
  const formattedTableString = formatTableDisplay(ticketTableDetails.hall, ticketTableDetails.table);

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      collectingAddress = false;
      if (processedLines.length > 0 && processedLines[processedLines.length - 1] !== '') {
        processedLines.push('');
      }
      continue;
    }

    // 1. Separator lines
    if (/^[-=_*]{3,}$/.test(trimmed) || /^[─━═―‒—–]{3,}$/.test(trimmed)) {
      collectingAddress = false;
      while (processedLines.length > 0 && processedLines[processedLines.length - 1] === '') {
        processedLines.pop();
      }
      processedLines.push('-'.repeat(targetWidth));
      continue;
    }

    // 2. Token line: Clean up any leading/trailing hyphens (e.g. "-- Token #2" -> "Token #2")
    if (/^[-=\s*]*token/i.test(trimmed)) {
      collectingAddress = false;
      const cleanToken = trimmed.replace(/^[-=\s*]+/, '').replace(/[-=\s*]+$/, '');
      const padLeft = Math.max(0, Math.floor((targetWidth - cleanToken.length) / 2));
      processedLines.push(' '.repeat(padLeft) + cleanToken);
      continue;
    }

    // 3. Headers: "KITCHEN ORDER", "KOT ORDER (R)", "KOT #...", "ORDER #..." (never prepend "1x"!)
    if (/^(?:\d+\s*[xX]\s+)?(kitchen\s*order(\s*ticket)?(\s*\([^)]*\))?(\s+\d+)?|kot\s*order(\s*\([^)]*\))?(\s+\d+)?|kot\s*#.*|kot\s*:.*|order\s*#.*|dine\s*in|takeaway|take\s*away|delivery|parcel|pickup|pick\s*up)$/i.test(trimmed)) {
      collectingAddress = false;
      const cleanHeader = trimmed
        .replace(/^[*_\-\s]+|[*_\-\s]+$/g, '')
        .replace(/^\d+\s*[xX]\s+(?=(?:kot|kitchen)\s*order\b)/i, '')
        .replace(/(\b(?:kot|kitchen)\s*order(?:\s*\([^)]*\))?)\s+\d+$/i, '$1')
        .trim();
      const specHeader = getNonDineInOrderType(cleanHeader);
      if (specHeader) {
        if (!hasPrintedOrderType) {
          const padLeft = Math.max(0, Math.floor((targetWidth - specHeader.length) / 2));
          processedLines.push(' '.repeat(padLeft) + specHeader);
          hasPrintedOrderType = true;
        }
        continue;
      }
      const padLeft = Math.max(0, Math.floor((targetWidth - cleanHeader.length) / 2));
      processedLines.push(' '.repeat(padLeft) + cleanHeader);
      continue;
    }

    // 3.5 Intercept standalone Order Type / Table lines before item parsing
    const standaloneSpecial = getNonDineInOrderType(trimmed);
    if (standaloneSpecial && /^(?:take\s*away|takeaway|take\-away|delivery|home\s*delivery|parcel|pickup|pick\s*up)(?:\s*[\/\-]\s*table.*|\s+table.*)?$/i.test(trimmed)) {
      collectingAddress = false;
      if (!hasPrintedOrderType) {
        const padLeft = Math.max(0, Math.floor((targetWidth - standaloneSpecial.length) / 2));
        processedLines.push(' '.repeat(padLeft) + standaloneSpecial);
        hasPrintedOrderType = true;
      }
      hasPrintedTable = true;
      continue;
    }

    if (!hasPrintedTable && !/^\d+\s*[xX]\s+/i.test(trimmed) && !trimmed.includes(':') && (
      /^(?:.*?[\/\-]\s*.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?|.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?)$/i.test(trimmed) ||
      /^(?:Non[\s\-_]*AC|AC|Main\s*Hall|Hall|Outdoor|Garden(?:\s*Area)?|Compound(?:\s*Area)?|VIP|Terrace|Roof)\s*[\/\-]\s*(?:Table\s*[-#:]?\s*)?\d+[A-Za-z]?$/i.test(trimmed)
    )) {
      collectingAddress = false;
      const cleaned = formatTableDisplay(ticketTableDetails.hall, ticketTableDetails.table, trimmed);
      const spec = getNonDineInOrderType(cleaned);
      if (spec) {
        if (!hasPrintedOrderType) {
          const padLeft = Math.max(0, Math.floor((targetWidth - spec.length) / 2));
          processedLines.push(' '.repeat(padLeft) + spec);
          hasPrintedOrderType = true;
        }
      } else {
        processedLines.push(`Table: ${cleaned}`);
      }
      hasPrintedTable = true;
      continue;
    }

    // 4. In Delivery KOT, check for Customer Phone Number
    const phoneMatch = trimmed.match(/^(?:ph(?:one)?|mob(?:ile)?|contact|tel(?:ephone)?)\s*[:.\-]?\s*(\+?[\d\s\-]{7,15})$/i)
      || (isDelivery && /^(\+?91[\-\s]?)?[6-9]\d{9}$/.test(trimmed) ? [null, trimmed] : null);
    if (phoneMatch) {
      collectingAddress = false;
      customerPhone = phoneMatch[1].trim();
      const phText = `Ph: ${customerPhone}`;
      const padLeft = Math.max(0, Math.floor((targetWidth - phText.length) / 2));
      processedLines.push(' '.repeat(padLeft) + phText);
      continue;
    }

    // 5. In Delivery KOT, check for Customer Address (omit "Address:" label on KOT)
    const addrMatch = trimmed.match(/^(?:address|addr|delivery\s*address|cust(?:omer)?\s*address)\s*[:.\-]?\s*(.*)$/i);
    if (addrMatch) {
      let addrVal = addrMatch[1].trim();
      customerAddress = addrVal;
      collectingAddress = true;
      if (addrVal) {
        const padLeft = Math.max(0, Math.floor((targetWidth - Math.min(targetWidth, addrVal.length)) / 2));
        processedLines.push(' '.repeat(padLeft) + addrVal);
      }
      continue;
    }

    // If continuation of address
    if (collectingAddress && isDelivery && !trimmed.includes(':') && !/^[-=_*]{3,}$/.test(trimmed) && !/^\d+\s*[xX]\s+/.test(trimmed)) {
      const padLeft = Math.max(0, Math.floor((targetWidth - Math.min(targetWidth, trimmed.length)) / 2));
      processedLines.push(' '.repeat(padLeft) + trimmed);
      continue;
    }
    collectingAddress = false;

    // 6. Metadata Lines: Zone/Table, Table, Guests, Waiter, Server, Date, Time, etc.
    const metaMatch = trimmed.match(/^(Zone\/Table|Zone|Table|Guests|Waiter|Server|Order Type|Date|Time|Cashier|Type|Customer|Name)(\s*:)(.*)$/i);
    if (metaMatch) {
      let label = metaMatch[1] + metaMatch[2];
      let val = metaMatch[3].trim();
      if (/^(?:Zone\/Table|Zone|Table)$/i.test(metaMatch[1])) {
        if (hasPrintedTable) {
          continue;
        }
        if (i + 1 < rawLines.length) {
          const nextTrim = rawLines[i + 1].trim();
          if (nextTrim && !nextTrim.includes(':') && !/^\d+\s*[xX]\s+/.test(nextTrim) && /^(?:Table|Tab|able|ble|le|e|[-#\/])?\s*[-#:]?\s*\d+[A-Za-z]?$/i.test(nextTrim)) {
            const joinSep = (/[A-Za-z]$/.test(val) && /^[a-z]/.test(nextTrim)) ? '' : ' ';
            val = (val + joinSep + nextTrim).trim();
            i++;
          }
        }
        const specialType = getNonDineInOrderType(formattedTableString) || getNonDineInOrderType(val) || getNonDineInOrderType(ticketTableDetails.hall);
        if (specialType) {
          if (!hasPrintedOrderType) {
            const padLeft = Math.max(0, Math.floor((targetWidth - specialType.length) / 2));
            processedLines.push(' '.repeat(padLeft) + specialType);
            hasPrintedOrderType = true;
          }
          hasPrintedTable = true;
          continue;
        }
        if (formattedTableString) {
          label = 'Table:';
          val = formattedTableString;
        } else {
          const cleanedTable = formatTableDisplay(ticketTableDetails.hall, ticketTableDetails.table, val);
          label = 'Table:';
          val = cleanedTable || val;
        }
        hasPrintedTable = true;
      } else if (/^(?:Order Type|Type)$/i.test(metaMatch[1])) {
        const specialType = getNonDineInOrderType(val);
        if (specialType) {
          if (!hasPrintedOrderType) {
            const padLeft = Math.max(0, Math.floor((targetWidth - specialType.length) / 2));
            processedLines.push(' '.repeat(padLeft) + specialType);
            hasPrintedOrderType = true;
          }
          continue;
        }
      }
      const metaText = `${label} ${val}`;
      processedLines.push(metaText);
      continue;
    }

    // 7. Check if line is an Item Note / Modifier / Choice / Customization / Instruction
    const isNote = (/^(\*|\-|\u2022)\s*/.test(trimmed) || /^(\*|\-|\u2022)?\s*(choice|option|note|modifier|addon|customization|extra|instruction)\s*:/i.test(trimmed))
      && !(/^[-*•\u2022]?\s*\d+\s*[xX]\s+/i.test(trimmed));
    if (isNote) {
      let noteText = trimmed;
      if (/^[*\-•\u2022]\s*/.test(noteText)) {
        noteText = noteText.replace(/^[*\-•\u2022]\s*/, '');
      }
      if (/^note\s*:\s*/i.test(noteText)) {
        noteText = noteText.replace(/^note\s*:\s*/i, '');
      }
      processedLines.push(`   - ${noteText}`);
      continue;
    }

    // 8. Check if line is an Indented Combo Item (e.g. "   1x Aalu Tikki Burger", "  1x Aalu Tikki Burger", "   - 1x Aalu Tikki Burger", "   - Aloo Gobi")
    const isIndented = /^\s{2,}/.test(rawLine) || /^\t/.test(rawLine);
    if (isIndented) {
      let subQty = '1';
      let subName = trimmed;

      const subQtyMatch = trimmed.match(/^[-*•\u2022]?\s*(\d+)\s*[xX]\s*(.+)$/);
      if (subQtyMatch) {
        subQty = subQtyMatch[1];
        subName = subQtyMatch[2].trim();
      } else {
        const subTrailingQtyMatch = trimmed.match(/^[-*•\u2022]?\s*(.+?)\s+(\d+)$/);
        if (subTrailingQtyMatch && !trimmed.includes(':')) {
          subQty = subTrailingQtyMatch[2];
          subName = subTrailingQtyMatch[1].trim();
        } else if (/^[-*•\u2022]\s*(.+)$/.test(trimmed)) {
          subName = trimmed.replace(/^[-*•\u2022]\s*/, '').trim();
        }
      }
      processedLines.push(`   ${subQty}x ${subName}`);
      continue;
    }

    // 9. Main KOT Item rows (e.g. "1x Combo123", "2x Butter Paneer Masala", "1x Bhel")
    const qtyPrefixMatch = trimmed.match(/^(\d+)\s*[xX]\s*(.+)$/);
    if (qtyPrefixMatch) {
      const qty = qtyPrefixMatch[1];
      const itemName = qtyPrefixMatch[2].trim();
      const itemStr = `${qty}x ${itemName}`;
      processedLines.push(itemStr);

      // Check if structured combo items exist for this item
      const structured = comboMap.get(itemName.toLowerCase());
      if (structured) {
        let hasSubLines = false;
        for (let j = i + 1; j < rawLines.length; j++) {
          const nextRaw = rawLines[j];
          const nextTrim = nextRaw.trim();
          if (!nextTrim) break;
          if (/^\s{2,}/.test(nextRaw) || /^\t/.test(nextRaw) || /^[-*•\u2022]/.test(nextTrim)) {
            hasSubLines = true;
            break;
          }
          break;
        }
        if (!hasSubLines) {
          if (structured.comboItems && structured.comboItems.length > 0) {
            for (const sub of structured.comboItems) {
              processedLines.push(`   ${sub.qty}x ${sub.name}`);
            }
          }
          if (structured.note) {
            let cleanN = structured.note.replace(/^[*\-•\u2022]\s*/, '').replace(/^note\s*:\s*/i, '');
            processedLines.push(`   - ${cleanN}`);
          }
        }
      }
      continue;
    }

    // If item row is formatted as "Item Name 1" or "Item Name 1 0.00 0.00" (never match KOT/Kitchen headers!)
    const itemMatch = trimmed.match(/^(.+?)\s+(\d+)(\s+[\d.,]+)?(\s+[\d.,]+)?$/);
    if (itemMatch && !trimmed.includes(':') && !/^(?:kot|kitchen)\s*order\b/i.test(trimmed) && !/^(?:kot|order|token)\s*#/i.test(trimmed)) {
      const itemName = itemMatch[1].trim();
      const qty = itemMatch[2];
      const itemStr = `${qty}x ${itemName}`;
      processedLines.push(itemStr);

      const structured = comboMap.get(itemName.toLowerCase());
      if (structured) {
        let hasSubLines = false;
        for (let j = i + 1; j < rawLines.length; j++) {
          const nextRaw = rawLines[j];
          const nextTrim = nextRaw.trim();
          if (!nextTrim) break;
          if (/^\s{2,}/.test(nextRaw) || /^\t/.test(nextRaw) || /^[-*•\u2022]/.test(nextTrim)) {
            hasSubLines = true;
            break;
          }
          break;
        }
        if (!hasSubLines) {
          if (structured.comboItems && structured.comboItems.length > 0) {
            for (const sub of structured.comboItems) {
              processedLines.push(`   ${sub.qty}x ${sub.name}`);
            }
          }
          if (structured.note) {
            let cleanN = structured.note.replace(/^[*\-•\u2022]\s*/, '').replace(/^note\s*:\s*/i, '');
            processedLines.push(`   - ${cleanN}`);
          }
        }
      }
      continue;
    }

    // Default line (centered)
    const padLeft = Math.max(0, Math.floor((targetWidth - trimmed.length) / 2));
    processedLines.push(' '.repeat(padLeft) + trimmed);
  }

  // Ensure top separator line exists if not already present
  if (processedLines.length > 0 && !processedLines[0].startsWith('-')) {
    processedLines.unshift('-'.repeat(targetWidth));
  }

  while (processedLines.length > 0 && processedLines[processedLines.length - 1] === '') {
    processedLines.pop();
  }

  return processedLines.join('\n');
}

function extractDiscountInfo(contentData, job, rawText) {
  let explicitDiscount = null;
  let structuredDiscount = null;
  let rawSubtotal = 0;
  let rawGrandTotal = 0;
  let rawTaxes = 0;
  let rawRoundOff = 0;
  let rawOtherCharges = 0;

  const lines = (rawText || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    // Detect explicit discount lines in raw receipt text
    if (/^(?:dine[\s\-]*in\s+discount|table\s+discount|order\s+discount|flat\s+discount|item\s+discount|special\s+discount|bill\s+discount|cust(?:omer)?\s+discount|general\s+discount|loyalty\s+discount|discount|disc\.?)\b/i.test(trimmed) &&
        !/after\s*disc/i.test(trimmed)) {
      let pct = 0;
      let amt = 0;
      const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) pct = parseFloat(pctMatch[1]);

      const rsMatch = trimmed.match(/(?:Rs\.?|₹)\s*([\d,]+\.?\d*)/i);
      if (rsMatch) {
        amt = parseFloat(rsMatch[1].replace(/,/g, ''));
      } else {
        const numMatch = trimmed.match(/[-]?\s*([\d,]+\.\d{2})(?!\s*%)/);
        if (numMatch) amt = parseFloat(numMatch[1].replace(/,/g, ''));
      }

      if (amt > 0 || pct > 0) {
        explicitDiscount = { amount: Math.abs(amt), percent: pct, rawLine: trimmed };
      }
    }

    const subMatch = trimmed.match(/(?:s\.?\s*total|sub\s*total|subtotal|s\-total)\s*:?\s*(?:rs\.?|₹)?\s*([\d,]+\.?\d*)/i);
    if (subMatch && !/after\s*disc/i.test(trimmed)) {
      const v = parseFloat(subMatch[1].replace(/,/g, ''));
      if (!isNaN(v) && v > 0) rawSubtotal = v;
    }

    const taxMatch = trimmed.match(/^(?:cgst|sgst|igst|gst|vat)[\d.%\s]*:?\s*(?:rs\.?|₹)?\s*([\d,]+\.?\d*)/i);
    if (taxMatch) {
      const v = parseFloat(taxMatch[1].replace(/,/g, ''));
      if (!isNaN(v) && v > 0) rawTaxes += v;
    }

    const roundMatch = trimmed.match(/^(?:round\s*off|rounding)\s*:?\s*(?:rs\.?|₹)?\s*([+\-]?[\d,]+\.?\d*)/i);
    if (roundMatch) {
      const v = parseFloat(roundMatch[1].replace(/,/g, ''));
      if (!isNaN(v)) rawRoundOff += v;
    }

    const chgMatch = trimmed.match(/^(?:service\s*charge|delivery(?:\s*charge)?|packaging(?:\s*charge)?|container(?:\s*charge)?|tips?)\b[\d.%\s]*:?\s*(?:rs\.?|₹)?\s*([\d,]+\.?\d*)/i);
    if (chgMatch) {
      const v = parseFloat(chgMatch[1].replace(/,/g, ''));
      if (!isNaN(v) && v > 0) rawOtherCharges += v;
    }

    const gtMatch = trimmed.match(/^(?:grand\s*total|final\s*total|net\s*amount|total\s*amount|total\s*payable|net\s*payable)\s*:?\s*(?:rs\.?|₹)?\s*([\d,]+\.?\d*)/i);
    if (gtMatch) {
      const v = parseFloat(gtMatch[1].replace(/,/g, ''));
      if (!isNaN(v) && v > 0) rawGrandTotal = v;
    }
  }

  // Check structured data
  const candidateObjects = [contentData, job];
  for (const obj of candidateObjects) {
    if (!obj || typeof obj !== 'object') continue;
    const dVal = obj.discount ?? obj.discount_amount ?? obj.discount_value ?? obj.table_discount ?? obj.dine_in_discount;
    if (dVal !== undefined && dVal !== null && dVal !== '') {
      const dNum = parseFloat(String(dVal).replace(/[^0-9.]/g, ''));
      if (!isNaN(dNum) && dNum > 0) {
        const dRate = parseFloat(String(obj.discount_rate ?? obj.discount_percent ?? obj.discount_pct ?? '').replace(/[^0-9.]/g, '')) || 0;
        structuredDiscount = { amount: dNum, percent: dRate };
        break;
      }
    }
  }

  if (explicitDiscount && explicitDiscount.amount > 0) return explicitDiscount;
  if (structuredDiscount && structuredDiscount.amount > 0) return structuredDiscount;

  // Mathematical Reconstruction: Missing Discount Auto-Detection
  if (rawSubtotal > 0 && rawGrandTotal > 0) {
    const expectedGt = Math.round((rawSubtotal + rawTaxes + rawOtherCharges + rawRoundOff) * 100) / 100;
    const diff = Math.round((expectedGt - rawGrandTotal) * 100) / 100;
    if (diff >= 0.50) {
      let calcPct = Math.round((diff / rawSubtotal) * 1000) / 10;
      if (Math.abs(calcPct - Math.round(calcPct)) <= 0.15) {
        calcPct = Math.round(calcPct);
      }
      return {
        amount: diff,
        percent: calcPct,
        isAutoCalculated: true
      };
    }
  }

  return null;
}

/**
 * Format Customer Bill to 46 columns, clean header/token and item table layout
 */
function formatBill(text, targetWidth = 46, contentData = null, job = null) {
  const rawLines = text.split('\n');
  const processedLines = [];
  let itemBuffer = [];
  let seenItemTable = false;
  let lastSubtotal = 0;
  let lastSubtotalAfterDisc = 0;
  let hasPrintedSubTotal = false;
  let hasPrintedTable = false;
  let hasPrintedServiceCharge = false;
  let hasPrintedDiscount = false;
  let activeServiceChargeAmount = 0;
  let totalTaxes = 0;

  const scInfo = extractServiceChargeInfo(contentData, job, (typeof config !== 'undefined' ? config : null), text);
  const ticketTableDetails = extractStructuredTableDetails(contentData, job, text);
  const formattedTableString = formatTableDisplay(ticketTableDetails.hall, ticketTableDetails.table);
  const discInfo = extractDiscountInfo(contentData, job, text);

  function getPendingDiscountLine() {
    if (hasPrintedDiscount || !discInfo || discInfo.amount <= 0) return null;
    let pct = discInfo.percent || 0;
    if (!pct && discInfo.amount > 0 && lastSubtotal > 0) {
      let calcP = Math.round((discInfo.amount / lastSubtotal) * 1000) / 10;
      if (Math.abs(calcP - Math.round(calcP)) <= 0.15) {
        calcP = Math.round(calcP);
      }
      pct = calcP;
    }
    let label = 'Discount:';
    if (pct > 0) {
      const pctStr = (pct % 1 === 0) ? pct.toString() : pct.toFixed(1);
      label = `Discount (${pctStr}%):`;
    }
    const right = 'Rs. ' + discInfo.amount.toFixed(2);
    const spaces = Math.max(1, targetWidth - label.length - right.length);
    hasPrintedDiscount = true;
    return label + ' '.repeat(spaces) + right;
  }

  function getPendingServiceChargeLine() {
    if (hasPrintedServiceCharge || !scInfo.enabled) return null;
    let base = lastSubtotalAfterDisc > 0 ? lastSubtotalAfterDisc : lastSubtotal;
    let scAmt = scInfo.amount > 0 ? scInfo.amount : (scInfo.percent > 0 && base > 0 ? Math.round(base * scInfo.percent) / 100 : 0);
    if (scAmt > 0) {
      let label = 'Service Charge:';
      if (scInfo.customLabel) {
        label = scInfo.customLabel;
      } else if (scInfo.percent > 0) {
        const pctStr = (scInfo.percent % 1 === 0) ? scInfo.percent.toString() : scInfo.percent.toFixed(1);
        label = `Service Charge (${pctStr}%):`;
      }
      const right = 'Rs. ' + scAmt.toFixed(2);
      const spaces = Math.max(1, targetWidth - label.length - right.length);
      hasPrintedServiceCharge = true;
      activeServiceChargeAmount = scAmt;
      return label + ' '.repeat(spaces) + right;
    }
    return null;
  }

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      processedLines.push('');
      continue;
    }

    // 1. Full-width separator lines
    if (/^[-=_*\u2500-\u257F\u2014\u2013]{3,}$/.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      processedLines.push('-'.repeat(targetWidth));
      continue;
    }

    // 1.5 Remove item/order notes and cooking instructions from CUSTOMER BILL only (notes remain on KOT)
    const isExplicitBillNote = /^(?:[-*\u2022]\s*)?(?:note|notes|item\s*note|special\s*note|cooking\s*(?:note|instruction|instructions)|instruction|instructions|special\s*instruction|special\s*instructions|remark|remarks|comment|comments|customization|modifier|addon|choice|option)\s*:/i.test(trimmed);
    const isItemRowWithPrices = /\s+\d+\s+[\d.,]+\s+[\d.,]+$/.test(trimmed);
    const isBulletBillNote = seenItemTable && !hasPrintedSubTotal && /^[-*\u2022]\s+\S/.test(trimmed) && !isItemRowWithPrices;
    if (isExplicitBillNote || isBulletBillNote) {
      continue;
    }

    // 2. Token line
    if (/^[-=\s*]*token/i.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      const cleanToken = trimmed.replace(/^[-=\s*]+/, '').replace(/[-=\s*]+$/, '');
      processedLines.push(cleanToken);
      continue;
    }

    // 3. Item Table Header: "Item Qty Price Amount"
    if (/^item\s+qty\s+price\s+amount/i.test(trimmed)) {
      seenItemTable = true;
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      if (!hasPrintedTable && formattedTableString) {
        processedLines.push(`Table: ${formattedTableString}`);
        hasPrintedTable = true;
      }
      const headerLine = 'Item'.padEnd(26) + 'Qty'.padStart(3) + 'Price'.padStart(8) + 'Amount'.padStart(9);
      processedLines.push(headerLine);
      continue;
    }

    // 4. Item Row with numbers (e.g. "... 1 119.00 119.00")
    const itemMatch = trimmed.match(/^(.+?)\s+(\d+)\s+([\d.,]+)\s+([\d.,]+)$/);
    if (itemMatch) {
      seenItemTable = true;
      const trailingNamePart = itemMatch[1].trim();
      const allParts = [...itemBuffer, trailingNamePart];
      itemBuffer = [];

      let fullName = '';
      for (let p = 0; p < allParts.length; p++) {
        const part = allParts[p];
        if (p === 0) {
          fullName = part;
        } else {
          if (fullName.endsWith(' ') || part.startsWith(' ')) {
            fullName += part;
          } else if (/^[\u0A81-\u0ACD\u0901-\u094D\u0300-\u036F]/.test(part)) {
            // Continuation of Unicode combining diacritic mark (e.g. ો, ી, ે, ા, ુ, ૂ, ં, ્)
            fullName += part;
          } else if (/\d$/.test(fullName) && /^\d/.test(part)) {
            // Continuation of split numbers (e.g. "2" + "50" -> "250")
            fullName += part;
          } else if (/[a-zA-Z\u0A80-\u0AFF\u0900-\u097F]$/.test(fullName) && /^[a-z\u0A80-\u0AFF\u0900-\u097F]/.test(part)) {
            // Continuation of split English/Gujarati/Hindi words without space (e.g. "ચી" + "ઝ" -> "ચીઝ")
            fullName += part;
          } else if (/[\-\/]$/.test(fullName) && /^\w/.test(part)) {
            fullName += part;
          } else {
            fullName += ' ' + part;
          }
        }
      }
      fullName = fullName.replace(/\s+/g, ' ').trim();

      const qty = itemMatch[2];
      const price = itemMatch[3];
      const amount = itemMatch[4];
      const nameColWidth = 26;

      if (getVisualWidth(fullName) <= nameColWidth) {
        const padLen = nameColWidth + (fullName.length - getVisualWidth(fullName));
        processedLines.push(fullName.padEnd(padLen) + qty.padStart(3) + price.padStart(8) + amount.padStart(9));
      } else {
        const nameLines = wrapText(fullName, nameColWidth);
        const line1Name = nameLines[0] || fullName;
        const line1Pad = nameColWidth + (line1Name.length - getVisualWidth(line1Name));
        processedLines.push(line1Name.padEnd(line1Pad) + qty.padStart(3) + price.padStart(8) + amount.padStart(9));

        for (let k = 1; k < nameLines.length; k++) {
          const kName = nameLines[k];
          const kPad = nameColWidth + (kName.length - getVisualWidth(kName));
          processedLines.push(kName.padEnd(kPad) + ' '.repeat(targetWidth - nameColWidth));
        }
      }
      continue;
    }

    // 5. Total Qty line (and combined Total Qty + Sub Total line)
    if (/^(?:tot(?:al)?\s*qty)\s*:/i.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }

      // Check if this line also contains Sub Total / S.Total (supporting Rs., ₹, or plain amount)
      const combinedSubMatch = trimmed.match(/^(?:tot(?:al)?\s*qty)\s*:\s*(\d+)\s+(?:s\.?\s*total|sub\s*total|subtotal|s\-total)\s*:?\s*(?:rs\.?|₹)?\s*([\d.,\-]+|\d+[.,]\d{2})/i);
      if (combinedSubMatch) {
        const qtyVal = combinedSubMatch[1].trim();
        let subAmt = combinedSubMatch[2].trim();
        if (!/^Rs\./i.test(subAmt)) subAmt = 'Rs. ' + subAmt.replace(/^(?:Rs\.?|₹)\s*/i, '');
        processedLines.push('Total Qty: ' + qtyVal);
        const subSpaces = Math.max(1, targetWidth - 'Sub Total:'.length - subAmt.length);
        processedLines.push('Sub Total:' + ' '.repeat(subSpaces) + subAmt);
        hasPrintedSubTotal = true;
        const numMatch = subAmt.match(/(\d+(?:\.\d+)?)/);
        if (numMatch) {
          const parsed = parseFloat(numMatch[1]);
          if (!isNaN(parsed) && parsed > 0) lastSubtotal = parsed;
        }
        const dLine = getPendingDiscountLine();
        if (dLine) {
          processedLines.push(dLine);
        }
        continue;
      }

      // Standalone Total Qty (normalize label to "Total Qty: ")
      const parts = trimmed.split(/:\s*/);
      const val = parts.slice(1).join(': ');
      processedLines.push('Total Qty: ' + val);

      // Check if immediate next non-empty line in rawLines is S.Total / Sub Total
      for (let j = i + 1; j < rawLines.length; j++) {
        const nextTrimmed = rawLines[j].trim();
        if (!nextTrimmed) continue;
        const nextSubMatch = nextTrimmed.match(/^(?:s\.?\s*total|sub\s*total|subtotal|s\-total)\s*:?\s*(?:rs\.?|₹)?\s*([\d.,\-]+|\d+[.,]\d{2})/i);
        if (nextSubMatch) {
          let subAmt = nextSubMatch[1].trim();
          if (!/^Rs\./i.test(subAmt)) subAmt = 'Rs. ' + subAmt.replace(/^(?:Rs\.?|₹)\s*/i, '');
          const subSpaces = Math.max(1, targetWidth - 'Sub Total:'.length - subAmt.length);
          processedLines.push('Sub Total:' + ' '.repeat(subSpaces) + subAmt);
          hasPrintedSubTotal = true;
          const numMatch = subAmt.match(/(\d+(?:\.\d+)?)/);
          if (numMatch) {
            const parsed = parseFloat(numMatch[1]);
            if (!isNaN(parsed) && parsed > 0) lastSubtotal = parsed;
          }
          const dLine = getPendingDiscountLine();
          if (dLine) {
            processedLines.push(dLine);
          }
          i = j; // Advance loop past this subtotal line
        }
        break;
      }
      continue;
    }

    // 6. Grand Total line
    if (/^(grand\s*total|final\s*total|net\s*amount|total\s*amount)/i.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }

      // If Discount was not injected before taxes, inject now
      const dLine = getPendingDiscountLine();
      if (dLine) {
        processedLines.push(dLine);
      }

      // If Service Charge was not injected before taxes, inject now
      const scLine = getPendingServiceChargeLine();
      if (scLine) {
        processedLines.push(scLine);
      }

      const twoCol = trimmed.match(/^(grand\s*total|final\s*total|net\s*amount|total\s*amount)\s*:?\s+(?:Rs\.?|₹)?\s*([\d.,\-]+|\d+[.,]\d{2})$/i);
      let left = 'Grand Total:';
      let right = '';
      if (twoCol) {
        left = twoCol[1].trim();
        if (!left.endsWith(':')) left += ':';
        right = twoCol[2].trim();
      } else {
        right = trimmed.replace(/^(?:grand\s*total|final\s*total|net\s*amount|total\s*amount)\s*:?\s*/i, '').trim();
      }

      let gtVal = 0;
      const gtMatch = right.match(/(\d+(?:\.\d+)?)/);
      if (gtMatch) {
        gtVal = parseFloat(gtMatch[1]);
      }

      // Ensure Service Charge is reflected in final total!
      if (activeServiceChargeAmount > 0 && gtVal > 0) {
        let base = lastSubtotalAfterDisc > 0 ? lastSubtotalAfterDisc : lastSubtotal;
        let expectedGt = base + activeServiceChargeAmount + totalTaxes;
        if (gtVal < expectedGt - 0.05) {
          gtVal = Math.round((gtVal + activeServiceChargeAmount) * 100) / 100;
        }
      }

      if (gtVal > 0) {
        right = 'Rs. ' + gtVal.toFixed(2);
      } else if (!/^Rs\./i.test(right)) {
        right = 'Rs. ' + right.replace(/^(?:Rs\.?|₹)\s*/i, '');
      }

      const spaces = Math.max(1, targetWidth - left.length - right.length);
      processedLines.push(left + ' '.repeat(spaces) + right);
      continue;
    }

    // 6.3 Dedicated Loyalty Discount line handling
    if (/^loyalty(?:\s*discount|\s*disc\.?|\s*points\s*discount)?/i.test(trimmed) || /discount\s*\(loyalty\)/i.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      if (hasPrintedDiscount) {
        continue;
      }

      let pct = 0;
      let hasPct = false;
      const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) {
        pct = parseFloat(pctMatch[1]);
        hasPct = !isNaN(pct);
      }

      let amtVal = 0;
      let hasAmt = false;
      const rsMatch = trimmed.match(/(?:Rs\.?|₹)\s*([\d,]+\.?\d*)/i);
      if (rsMatch) {
        amtVal = parseFloat(rsMatch[1].replace(/,/g, ''));
        hasAmt = !isNaN(amtVal);
      } else {
        const numMatch = trimmed.match(/[-]?\s*([\d,]+\.\d{2})(?!\s*%)/);
        if (numMatch) {
          amtVal = parseFloat(numMatch[1].replace(/,/g, ''));
          hasAmt = !isNaN(amtVal);
        }
      }

      if (!hasAmt && hasPct && lastSubtotal > 0) {
        amtVal = Math.round(lastSubtotal * pct) / 100;
        hasAmt = true;
      }

      if (!hasPct && hasAmt && lastSubtotal > 0 && amtVal > 0) {
        pct = Math.round((amtVal / lastSubtotal) * 1000) / 10;
        hasPct = true;
      }

      if ((hasPct && pct <= 0) || (hasAmt && amtVal <= 0) || (!hasPct && !hasAmt)) {
        continue;
      }

      let label = 'Loyalty Discount:';
      if (hasPct && pct > 0) {
        const pctStr = (pct % 1 === 0) ? pct.toString() : pct.toFixed(1);
        label = `Loyalty Discount (${pctStr}%):`;
      }

      const right = 'Rs. ' + amtVal.toFixed(2);
      const spaces = Math.max(1, targetWidth - label.length - right.length);
      processedLines.push(label + ' '.repeat(spaces) + right);
      hasPrintedDiscount = true;
      continue;
    }

    // 6.4 Subtotal After Disc. line handling
    const subAfterDiscMatch = trimmed.match(/^(?:subtotal|sub\s*total|s\.?\s*total|s\-total|net\s*sub\s*total|net\s*subtotal)\s+(?:after|post)\s+(?:disc\.?|discount)\s*:?\s*(?:Rs\.?|₹)?\s*([\d.,\-]+|\d+[.,]\d{2})$/i);
    if (subAfterDiscMatch) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      const label = 'Subtotal After Disc.:';
      let right = subAfterDiscMatch[1].trim();
      const numMatch = right.match(/(\d+(?:\.\d+)?)/);
      if (numMatch) {
        const parsed = parseFloat(numMatch[1]);
        if (!isNaN(parsed) && parsed > 0) lastSubtotalAfterDisc = parsed;
      }
      if (!/^Rs\./i.test(right)) right = 'Rs. ' + right.replace(/^(?:Rs\.?|₹)\s*/i, '');
      const spaces = Math.max(1, targetWidth - label.length - right.length);
      processedLines.push(label + ' '.repeat(spaces) + right);
      continue;
    }

    // 6.5 Dedicated General Discount line handling (matching Dine-In Discount, Table Discount, Disc, etc.)
    if (/^(?:dine[\s\-]*in\s+discount|table\s+discount|order\s+discount|flat\s+discount|item\s+discount|special\s+discount|bill\s+discount|cust(?:omer)?\s+discount|general\s+discount|discount|disc\.?)\b/i.test(trimmed) && !/after\s*disc/i.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      if (hasPrintedDiscount) {
        continue;
      }

      let pct = 0;
      let hasPct = false;
      const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) {
        pct = parseFloat(pctMatch[1]);
        hasPct = !isNaN(pct);
      }

      let amtVal = 0;
      let hasAmt = false;
      const rsMatch = trimmed.match(/(?:Rs\.?|₹)\s*([\d,]+\.?\d*)/i);
      if (rsMatch) {
        amtVal = parseFloat(rsMatch[1].replace(/,/g, ''));
        hasAmt = !isNaN(amtVal);
      } else {
        const numMatch = trimmed.match(/[-]?\s*([\d,]+\.\d{2})(?!\s*%)/);
        if (numMatch) {
          amtVal = parseFloat(numMatch[1].replace(/,/g, ''));
          hasAmt = !isNaN(amtVal);
        }
      }

      if (!hasAmt && hasPct && lastSubtotal > 0) {
        amtVal = Math.round(lastSubtotal * pct) / 100;
        hasAmt = true;
      }

      if (!hasPct && hasAmt && lastSubtotal > 0 && amtVal > 0) {
        pct = Math.round((amtVal / lastSubtotal) * 1000) / 10;
        hasPct = true;
      }

      if ((hasPct && pct <= 0) || (hasAmt && amtVal <= 0) || (!hasPct && !hasAmt)) {
        continue;
      }

      let label = 'Discount:';
      if (hasPct && pct > 0) {
        const pctStr = (pct % 1 === 0) ? pct.toString() : pct.toFixed(1);
        label = `Discount (${pctStr}%):`;
      }

      const right = 'Rs. ' + amtVal.toFixed(2);
      const spaces = Math.max(1, targetWidth - label.length - right.length);
      processedLines.push(label + ' '.repeat(spaces) + right);
      hasPrintedDiscount = true;
      continue;
    }

    // 6.6 Dedicated Service Charge line handling
    if (/^service\s*charge/i.test(trimmed)) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }

      let pct = 0;
      let hasPct = false;
      const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) {
        pct = parseFloat(pctMatch[1]);
        hasPct = !isNaN(pct);
      }

      let amtVal = 0;
      let hasAmt = false;
      const rsMatch = trimmed.match(/(?:Rs\.?|₹)\s*([\d,]+\.?\d*)/i);
      if (rsMatch) {
        amtVal = parseFloat(rsMatch[1].replace(/,/g, ''));
        hasAmt = !isNaN(amtVal);
      } else {
        const numMatch = trimmed.match(/[-]?\s*([\d,]+\.\d{2})(?!\s*%)/);
        if (numMatch) {
          amtVal = parseFloat(numMatch[1].replace(/,/g, ''));
          hasAmt = !isNaN(amtVal);
        }
      }

      if (!hasAmt && hasPct && lastSubtotal > 0) {
        amtVal = Math.round(lastSubtotal * pct) / 100;
        hasAmt = true;
      }

      // If disabled, zero amount, 0%, or explicitly disabled: do NOT display it!
      if ((hasPct && pct <= 0) || (hasAmt && amtVal <= 0) || (!hasPct && !hasAmt) || /\b(disabled|none|off|no)\b/i.test(trimmed)) {
        continue;
      }

      let label = 'Service Charge:';
      if (hasPct && pct > 0) {
        const pctStr = (pct % 1 === 0) ? pct.toString() : pct.toFixed(1);
        label = `Service Charge (${pctStr}%):`;
      } else if (scInfo.customLabel) {
        label = scInfo.customLabel;
      }

      const right = 'Rs. ' + amtVal.toFixed(2);
      const spaces = Math.max(1, targetWidth - label.length - right.length);
      processedLines.push(label + ' '.repeat(spaces) + right);
      hasPrintedServiceCharge = true;
      activeServiceChargeAmount = amtVal;
      continue;
    }

    // 7. Sub Total, CGST, SGST, IGST, GST, Round Off lines
    const subtotalMatch = trimmed.match(/^(subtotal|sub\s*total|s\.?\s*total|s\-total|cgst[\d.%\s]*|sgst[\d.%\s]*|igst[\d.%\s]*|gst[\d.%\s]*|vat[\d.%\s]*|round\s*off[\d.%\s]*|rounding|delivery\s*charge[\d.%\s]*|packaging\s*charge[\d.%\s]*|container\s*charge[\d.%\s]*|tips?)\s*:?\s+(?:rs\.?|₹)?\s*([\d.,\-]+|\d+[.,]\d{2})$/i);
    if (subtotalMatch) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      let label = subtotalMatch[1].trim();
      let right = subtotalMatch[2].trim();

      // Normalize any abbreviation of Sub Total to full label "Sub Total"
      if (/^(sub\s*total|subtotal|s\.?\s*total|s\-total)$/i.test(label) && !/after\s*disc/i.test(label)) {
        if (hasPrintedSubTotal) {
          continue; // Already printed after Total Qty, avoid duplicate
        }
        label = 'Sub Total';
        const numMatch = right.match(/(\d+(?:\.\d+)?)/);
        if (numMatch) {
          const parsed = parseFloat(numMatch[1]);
          if (!isNaN(parsed) && parsed > 0) lastSubtotal = parsed;
        }
        hasPrintedSubTotal = true;
        if (!/^Rs\./i.test(right)) right = 'Rs. ' + right.replace(/^(?:Rs\.?|₹)\s*/i, '');
        const subSpaces = Math.max(1, targetWidth - 'Sub Total:'.length - right.length);
        processedLines.push('Sub Total:' + ' '.repeat(subSpaces) + right);
        const dLine = getPendingDiscountLine();
        if (dLine) {
          processedLines.push(dLine);
        }
        continue;
      }

      // Check if this is a tax line (CGST, SGST, IGST, GST, VAT)
      if (/^(cgst|sgst|igst|gst|vat)/i.test(label)) {
        // Before printing first tax line, inject Discount if available!
        const dLine = getPendingDiscountLine();
        if (dLine) {
          processedLines.push(dLine);
        }

        // Before printing first tax line, inject Service Charge if enabled!
        const scLine = getPendingServiceChargeLine();
        if (scLine) {
          processedLines.push(scLine);
        }

        const isZeroPercent = /\b0+(\.0+)?\s*%/i.test(label);
        const isZeroAmount = /^([A-Za-z.\s]*\s*)?0+(\.0+)?$/.test(right.replace(/^Rs\.?\s*/i, ''));
        if (isZeroPercent || (!/\d/.test(label) && isZeroAmount)) {
          continue; // Skip printing this 0% GST line
        }

        const taxNumMatch = right.match(/(\d+(?:\.\d+)?)/);
        if (taxNumMatch) {
          totalTaxes += parseFloat(taxNumMatch[1]);
        }
      }

      if (!label.endsWith(':')) label += ':';
      if (!/^Rs\./i.test(right)) right = 'Rs. ' + right.replace(/^(?:Rs\.?|₹)\s*/i, '');
      const spaces = Math.max(1, targetWidth - label.length - right.length);
      processedLines.push(label + ' '.repeat(spaces) + right);
      continue;
    }

    // 7.5 Customer Address (Bill): Skip empty/"Address on file" placeholders and merge wrapped lines
    const addrMatch = trimmed.match(/^(?:address|addr|location|delivery\s*address)\s*[:.\-]?\s*(.*)$/i);
    if (addrMatch) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      let addrVal = addrMatch[1].trim();
      while (i + 1 < rawLines.length) {
        const nextLine = rawLines[i + 1].trim();
        if (nextLine && !/^(?:token|item|qty|tot|total|sub|grand|cashier|ph|phone|mob|mobile|date|bill|table|zone|order|name|customer|cgst|sgst|igst|gst|discount|service|thanks|thank\s*you)\b/i.test(nextLine) && !/^[-=_*]{3,}$/.test(nextLine)) {
          if (/[a-zA-Z]$/.test(addrVal) && /^[a-z]/.test(nextLine)) {
            addrVal += nextLine;
          } else {
            addrVal += ' ' + nextLine;
          }
          i++;
        } else {
          break;
        }
      }
      addrVal = addrVal.replace(/\s+/g, ' ').trim();
      if (isPlaceholderAddress(addrVal)) {
        processedLines.push('Address: N/A');
      } else {
        processedLines.push(`Address: ${addrVal}`);
      }
      continue;
    }

    // 8. Info Labels: "Date:", "Bill:", "Zone:", "Zone/Table:", "Hall:", "Cashier:", "Name:"
    const infoMatch = trimmed.match(/^(Date|Bill|Zone\/Table|Zone|Hall|Area|Section|Cashier|Name|Table\s*No\.?|Table|Time|Server|Customer|Order\s*Type|Type)(\s*:)(.*)$/i);
    if (infoMatch) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      const labelKey = infoMatch[1];
      const colon = infoMatch[2] + ' ';
      let rest = infoMatch[3].trim();
      if (/^(?:Table\s*No\.?|Table|Zone|Zone\/Table|Hall|Area|Section)$/i.test(labelKey)) {
        if (hasPrintedTable) {
          continue;
        }
        // Merge wrapped table continuation line if next line has the table number (e.g. "Table - 4", "le 4", "able 4")
        if (i + 1 < rawLines.length) {
          const nextTrim = rawLines[i + 1].trim();
          if (nextTrim && !nextTrim.includes(':') && !/^\d+\s*[xX]\s+/.test(nextTrim) && /^(?:Table|Tab|able|ble|le|e|[-#\/])?\s*[-#:]?\s*\d+[A-Za-z]?$/i.test(nextTrim)) {
            const joinSep = (/[A-Za-z]$/.test(rest) && /^[a-z]/.test(nextTrim)) ? '' : ' ';
            rest = (rest + joinSep + nextTrim).trim();
            i++;
          }
        }
        const specialType = getNonDineInOrderType(formattedTableString) || getNonDineInOrderType(rest) || getNonDineInOrderType(ticketTableDetails.hall);
        if (specialType) {
          processedLines.push(`Order Type: ${specialType}`);
          hasPrintedTable = true;
          continue;
        }
        if (formattedTableString) {
          processedLines.push(`Table: ${formattedTableString}`);
        } else {
          const cleanedTable = formatTableDisplay(ticketTableDetails.hall, ticketTableDetails.table, rest);
          processedLines.push(`Table: ${cleanedTable || rest}`);
        }
        hasPrintedTable = true;
        continue;
      } else if (/^(?:Order\s*Type|Type)$/i.test(labelKey)) {
        const specialType = getNonDineInOrderType(rest);
        processedLines.push(`Order Type: ${specialType || rest}`);
        continue;
      } else {
        processedLines.push(labelKey + colon + rest);
      }
      continue;
    }

    // 8.5 Standalone table line without colon in Bill header (e.g. "Non AC / Non AC Table - 4" or "Non AC - 4")
    if (!hasPrintedTable && !seenItemTable && !trimmed.includes(':') && (
      /^(?:.*?[\/\-]\s*.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?|.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?)$/i.test(trimmed) ||
      /^(?:Non[\s\-_]*AC|AC|Main\s*Hall|Hall|Outdoor|Garden(?:\s*Area)?|Compound(?:\s*Area)?|VIP|Terrace|Roof)\s*[\/\-]\s*(?:Table\s*[-#:]?\s*)?\d+[A-Za-z]?$/i.test(trimmed)
    )) {
      const cleanedTable = formattedTableString || formatTableDisplay(ticketTableDetails.hall, ticketTableDetails.table, trimmed);
      processedLines.push(`Table: ${cleanedTable || trimmed}`);
      hasPrintedTable = true;
      continue;
    }

    // 9. If this is an item name fragment line (no colons, text only)
    if (!trimmed.includes(':') && seenItemTable) {
      itemBuffer.push(trimmed);
      continue;
    }

    // Default:
    if (itemBuffer.length > 0) {
      processedLines.push(...itemBuffer);
      itemBuffer = [];
    }
    processedLines.push(rawLine.trimEnd());
  }

  if (itemBuffer.length > 0) {
    processedLines.push(...itemBuffer);
  }

  return processedLines.join('\n');
}

/**
 * Format receipt (delegates to KOT or Bill formatter)
 */
function formatReceipt(text, targetWidth = 46, contentData = null, job = null) {
  const jobType = (job && job.job_type) ? String(job.job_type).toLowerCase().trim() : '';
  if (jobType === 'kot' || jobType === 'kitchen' || isKOT(text)) {
    return formatKOT(text, targetWidth, contentData, job);
  }
  return formatBill(text, targetWidth, contentData, job);
}



/**
 * Mark job as completed
 */
async function markJobCompleted(jobId) {
  try {
    await api.put(`/print-queue/${jobId}/completed`);
    console.log(`[INFO] Job ${jobId} marked as completed`);
  } catch (error) {
    console.error(`[ERROR] Failed to mark job completed: ${error.message}`);
  }
}

/**
 * Mark job as failed
 */
async function markJobFailed(jobId, errorMsg) {
  try {
    await api.put(`/print-queue/${jobId}/failed`, {
      error_message: errorMsg
    });
    console.log(`[WARN] Job ${jobId} marked as failed`);
  } catch (error) {
    console.error(`[ERROR] Failed to mark job failed: ${error.message}`);
  }
}

// ==========================================
// Process Management & Duplicate Prevention
// ==========================================



const LOCK_FILE = fs.existsSync(GLOBAL_BRIDGE_DIR)
  ? path.join(GLOBAL_BRIDGE_DIR, `print-worker-${config.restaurant_id}.lock`)
  : path.join(os.tmpdir(), `print-worker-${config.restaurant_id}.lock`);
const PROCESSED_JOBS_FILE = fs.existsSync(GLOBAL_BRIDGE_DIR)
  ? path.join(GLOBAL_BRIDGE_DIR, `.processed_jobs_${config.restaurant_id}.json`)
  : path.join(path.resolve('.'), '.processed_jobs.json');

// 1. Single-Instance Lock across all user and service sessions (immune to Windows PID reuse)
function isNodeWorkerPid(pid) {
  if (!pid || isNaN(pid)) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    return false;
  }
  if (process.platform === 'win32') {
    try {
      const out = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { windowsHide: true, encoding: 'utf8', timeout: 3000 });
      return /"node\.exe"/i.test(out);
    } catch (e) {
      return false;
    }
  }
  return true;
}

function acquireLock() {
  if (fs.existsSync(LOCK_FILE)) {
    try {
      const content = fs.readFileSync(LOCK_FILE, 'utf-8').trim();
      const pid = parseInt(content, 10);
      if (pid && !isNaN(pid) && pid !== process.pid) {
        if (isNodeWorkerPid(pid)) {
          console.error(`[ERROR] Another instance of Print Worker (PID: ${pid}) is already running.`);
          console.error(`[ERROR] Running multiple instances causes duplicate receipt prints.`);
          console.error(`[ERROR] Exiting this process immediately to prevent duplicate prints.`);
          process.exit(0);
        } else {
          // PID is dead or was reused by an unrelated Windows process after crash/restart
          console.log(`[WARN] Cleaned up stale lock file from PID ${pid}`);
        }
      }
    } catch (e) { }
  }
  try {
    fs.writeFileSync(LOCK_FILE, process.pid.toString(), 'utf-8');
  } catch (e) { }
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const content = fs.readFileSync(LOCK_FILE, 'utf-8').trim();
      if (content === process.pid.toString()) {
        fs.unlinkSync(LOCK_FILE);
      }
    }
  } catch (e) { }
}

// 2. Persistent Processed Jobs (Survives worker restarts)
let processedJobIds = new Set();

function loadProcessedJobs() {
  try {
    if (fs.existsSync(PROCESSED_JOBS_FILE)) {
      const data = JSON.parse(fs.readFileSync(PROCESSED_JOBS_FILE, 'utf-8'));
      if (Array.isArray(data)) {
        processedJobIds = new Set(data.slice(-500)); // Keep last 500 jobs
        console.log(`[INFO] Loaded ${processedJobIds.size} previously processed job(s) from cache.`);
      }
    }
  } catch (e) {
    processedJobIds = new Set();
  }
}

function saveProcessedJob(jobId) {
  processedJobIds.add(jobId);
  try {
    const list = Array.from(processedJobIds).slice(-500);
    fs.writeFileSync(PROCESSED_JOBS_FILE, JSON.stringify(list, null, 2), 'utf-8');
  } catch (e) { }
}

// 3. Debounce identical receipt content received within 5 seconds on the SAME printer
const recentContentHashes = new Map();
const failedJobRetries = new Map();

function isDuplicateContent(content, targetPrinter = '', jobId = '', metaKey = '') {
  if (!content || typeof content !== 'string') return false;
  const normalized = content.trim().replace(/\s+/g, ' ');
  const pName = (typeof targetPrinter === 'object' && targetPrinter !== null) ? (targetPrinter.printerName || '') : String(targetPrinter || '');
  const pKey = (pName || 'default').trim().toLowerCase();
  const extraKey = metaKey ? `:::${String(metaKey).trim()}` : '';
  const key = `${pKey}${extraKey}:::${normalized}`;
  const now = Date.now();

  if (recentContentHashes.has(key)) {
    const lastPrinted = recentContentHashes.get(key);
    if (now - lastPrinted < 5000) { // 5-second rapid double-click debounce per printer
      return true;
    }
  }

  recentContentHashes.set(key, now);

  // Clean old entries (> 30s)
  for (const [k, timestamp] of recentContentHashes.entries()) {
    if (now - timestamp > 30000) {
      recentContentHashes.delete(k);
    }
  }

  return false;
}

let isPolling = false;
let pollStartedAt = 0;

/**
 * Poll for pending jobs
 */
async function pollPrintJobs() {
  if (isPolling) {
    // Safety watchdog: never allow a hung job or socket to freeze polling forever
    if (pollStartedAt > 0 && (Date.now() - pollStartedAt) > 45000) {
      console.warn(`[WARN] Previous poll stuck for >45s. Resetting poll lock.`);
      isPolling = false;
    } else {
      return; // Previous poll is still executing, skip
    }
  }

  isPolling = true;
  pollStartedAt = Date.now();

  try {
    const response = await api.get(`/print-queue/${config.restaurant_id}/pending`);
    setBackendState(true);
    lastSuccessfulPoll = Date.now();
    writeHeartbeat("healthy");

    if (!response.data.success) {
      console.error(`[ERROR] API error: ${response.data.message}`);
      return;
    }

    const jobs = response.data.data.jobs || [];

    if (jobs.length === 0) {
      return;
    }

    // Filter out jobs already processed
    const newJobs = jobs.filter(j => !processedJobIds.has(j.job_id));

    if (newJobs.length === 0) {
      return;
    }

    console.log(`[INFO] Found ${newJobs.length} pending job(s)`);

    await Promise.all(newJobs.map(async (job) => {
      // Mark as being processed locally immediately to prevent duplicate pick up
      saveProcessedJob(job.job_id);

      console.log(`[INFO] Processing Job ${job.job_id} (${job.job_type})`);

      try {
        try {
          fs.writeFileSync(path.join(GLOBAL_BRIDGE_DIR, 'last_job.json'), JSON.stringify(job, null, 2), 'utf-8');
        } catch (e) { }

        // Parse content data
        let contentData = job.content_data;
        if (typeof contentData === 'string') {
          try {
            contentData = JSON.parse(contentData);
          } catch (e) { }
        }

        let content = (contentData && typeof contentData.content === 'string')
          ? contentData.content
          : (typeof contentData === 'string' ? contentData : (contentData && contentData.content != null ? String(contentData.content) : ''));

        if (!hasPrintableContent(content)) {
          console.warn(`[WARN] Skipping blank print job ${job.job_id} (server_type: ${job.job_type || 'unknown'}, empty content)`);
          failedJobRetries.delete(job.job_id);
          markJobCompleted(job.job_id).catch(() => {});
          return;
        }

        // Only extract/lookup customer address from explicit structured fields or real Delivery/Address lines
        // (Never treat restaurant footer phone number as customer phone!)
        const rawAddrMatch = content.match(/(?:address|addr|location|delivery\s*address)\s*[:.\-]?\s*(.*)/i);
        const rawAddrText = rawAddrMatch ? rawAddrMatch[1].trim() : '';
        const isDeliveryOrder = (job && String(job.job_type || '').toLowerCase() === 'delivery') || /\b(?:home\s*delivery|delivery\s*order|order\s*type\s*[:.\-]?\s*delivery)\b/i.test(content);

        // Read phone only from the header/customer section (before Item / Total / Thank You)
        const headerSection = content.split(/\b(?:Item\s+Qty|Grand\s*Total|Sub\s*Total|Thank\s*You)/i)[0] || '';
        const phoneMatch = headerSection.match(/(?:ph|phone|mob|mobile|contact|tel)\s*[:.\-]?\s*(\+?[\d\s\-]{7,15})/i);
        const customerPhone = phoneMatch ? phoneMatch[1] : '';

        // Extract complete untruncated customer address from explicit structured payload fields
        let completeAddress = extractCustomerAddress(contentData, job);

        // If not found in payload fields, only lookup cache for Delivery orders or explicit Address lines
        if ((!completeAddress || completeAddress.endsWith('Go')) && (isDeliveryOrder || rawAddrMatch)) {
          const lookedUp = lookupCustomerAddress(customerPhone, rawAddrText);
          if (lookedUp) {
            completeAddress = lookedUp;
          }
        }

        if (completeAddress && !isPlaceholderAddress(completeAddress)) {
          console.log(`[INFO] Customer Address: ${completeAddress}`);
          if (customerPhone && (isDeliveryOrder || rawAddrMatch)) {
            rememberCustomerAddress(customerPhone, completeAddress);
          }
          content = injectCompleteAddress(content, completeAddress);
        }

        const jobType = (job && job.job_type) ? String(job.job_type).toLowerCase().trim() : '';
        const isKitchenTicket = jobType === 'kot' || jobType === 'kitchen' || isKOT(content);
        console.log(`[INFO] Job ${job.job_id} detected as ${isKitchenTicket ? 'KOT' : 'BILL'} (server_type: ${job.job_type || 'unknown'})`);

        // Resolve target printer: printer_map (by job.printer_id) -> exact device_name -> tick boxes -> fail
        const installedList = getInstalledWindowsPrinters();
        const routing = resolveTargetPrintersForJob(job, content, contentData, isKitchenTicket, null, installedList);
        const targetPrinters = routing.targetPrinters;
        const chosenPrinterLog = routing.failed ? 'NONE' : (targetPrinters.map(t => t.printerName).join(', ') || 'NONE');
        console.log(`[INFO] Route | job_id=${job.job_id} | job_type=${job.job_type || 'unknown'} | printer_id=${job.printer_id ?? 'null'} | printer_name=${job.printer_name ?? 'null'} | device_name=${job.device_name ?? 'null'} | windows_printer=${chosenPrinterLog} | reason=${routing.reason}`);

        if (routing.failed) {
          console.error(`[ERROR] ${routing.errorMessage}`);
          failedJobRetries.delete(job.job_id);
          markJobFailed(job.job_id, routing.errorMessage).catch(() => {});
          return;
        }

        if (routing.disabledByRule || targetPrinters.length === 0) {
          const scopeLabel = routing.nonDineInType ? `${routing.nonDineInType} ` : 'Dine-In ';
          console.log(`[INFO] ${scopeLabel}${isKitchenTicket ? 'KOT' : 'BILL'} printing disabled by printer settings (Job: ${job.job_id}). Marking completed.`);
          failedJobRetries.delete(job.job_id);
          markJobCompleted(job.job_id).catch(() => {});
          return;
        }

        // Build optional order metadata key so two rapid Pickup KOTs with identical items are NOT dropped
        const orderMetaKey = [
          (contentData && (contentData.order_id || contentData.token_number || contentData.kot_number || contentData.timestamp)) || '',
          (job && (job.order_id || job.created_at)) || ''
        ].filter(Boolean).join('|');

        let skippedAsDuplicateCount = 0;
        const results = await Promise.all(targetPrinters.map(async (target) => {
          const targetPrinterName = target.printerName;
          console.log(`[INFO] Routing to ${target.role}: ${targetPrinterName || '(Windows Default)'}`);

          // Check for rapid identical duplicate on THIS specific printer
          if (isDuplicateContent(content, targetPrinterName, job.job_id, orderMetaKey)) {
            skippedAsDuplicateCount++;
            console.log(`[WARN] Duplicate print request detected within 5s for ${targetPrinterName || 'default'} (Job: ${job.job_id}, type: ${job.job_type || 'print'}). Skipping physical print.`);
            return false;
          }

          // Print locally (parallelized across target printers)
          return await printLocally(job.job_id, content, completeAddress || '', targetPrinterName, contentData, job);
        }));
        const anySuccess = results.some(Boolean);

        if (anySuccess) {
          failedJobRetries.delete(job.job_id);
          // Immediately mark completed on server in background without blocking
          markJobCompleted(job.job_id).catch(() => {});
        } else if (skippedAsDuplicateCount === targetPrinters.length && targetPrinters.length > 0) {
          // Intentionally debounced duplicate: complete on server so it does not loop
          failedJobRetries.delete(job.job_id);
          markJobCompleted(job.job_id).catch(() => {});
        } else {
          // Real print failure: retry up to 3 times before reporting failed on server
          const retries = (failedJobRetries.get(job.job_id) || 0) + 1;
          failedJobRetries.set(job.job_id, retries);
          if (retries < 3) {
            console.warn(`[WARN] Job ${job.job_id} failed on all target printers (attempt ${retries}/3). Will retry on next poll.`);
            processedJobIds.delete(job.job_id);
          } else {
            console.error(`[ERROR] Job ${job.job_id} failed after ${retries} attempts. Marking as failed on server.`);
            failedJobRetries.delete(job.job_id);
            markJobFailed(job.job_id, 'Print failed on all target printers').catch(() => {});
          }
        }
      } catch (error) {
        console.error(`[ERROR] Error processing job ${job.job_id}: ${error.message}`);
        markJobFailed(job.job_id, error.message).catch(() => {});
        processedJobIds.delete(job.job_id);
      }
    }));
  } catch (error) {
    setBackendState(false, error.message);
    writeHeartbeat("unhealthy");
  } finally {
    isPolling = false;
  }
}

/**
 * Main loop
 */
async function start() {
  acquireLock();
  loadProcessedJobs();
  loadCustomerAddresses();
  loadRecentTables();

  const pollingInterval = Math.min(config.polling_interval || 150, 150);

  console.log(`[INFO] Printer Bridge Started`);
  console.log(`[INFO] Print worker started (PID: ${process.pid})`);
  console.log(`[INFO] Polling interval: ${pollingInterval}ms (Ultra-Fast Mode)`);

  console.log(`[INFO] Configured Printers:`);
  console.log(`[INFO]   - Default Printer: ${config.printer_name || '(Windows Default)'}`);
  if (config.bill_printer_name) console.log(`[INFO]   - Bill Printer: ${config.bill_printer_name}`);
  if (config.kot_printer_name)  console.log(`[INFO]   - KOT Printer: ${config.kot_printer_name}`);
  if (config.bar_printer_name)  console.log(`[INFO]   - Bar Printer: ${config.bar_printer_name}`);
  if (config.delivery_printer_name) console.log(`[INFO]   - Delivery Printer: ${config.delivery_printer_name}`);
  if (config.printers && typeof config.printers === 'object') {
    for (const [key, val] of Object.entries(config.printers)) {
      console.log(`[INFO]   - Printer [${key}]: ${val}`);
    }
  }

  // Pre-warm persistent PowerShell print daemons in background (never blocks polling)
  prewarmPrintDaemons();

  // Initial poll
  await pollPrintJobs();

  // Schedule polling (fast 800ms interval)
  setInterval(pollPrintJobs, pollingInterval);
}

// Handle graceful shutdown
function cleanupAndExit() {
  console.log('[INFO] Printer Bridge Stopped');
  shutdownPrintDaemons(false);
  releaseLock();
  process.exit(0);
}

process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
process.on('exit', () => {
  shutdownPrintDaemons(true);
  releaseLock();
});

export { formatKOT, formatBill, formatReceipt, wrapText, resolvePrinterForJob, resolveTargetPrintersForJob, findExactInstalledPrinter, detectNonDineInOrderType, isDuplicateContent, isKOT, extractServiceChargeInfo, formatTableDisplay, getNonDineInOrderType, extractJobLogDetails };

const isMain = process.argv[1] && (process.argv[1].endsWith('print-worker-restaurant.js') || process.argv[1].endsWith('print-worker-restaurant'));
if (isMain) {
  start().catch(error => {
    console.error('Fatal error:', error);
    releaseLock();
    process.exit(1);
  });
}
