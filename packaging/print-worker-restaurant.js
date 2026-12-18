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
  console.error(`❌ Config file not found: ${configPath}`);
  console.error(`Please create print-worker-config.json with:`);
  console.error(`{
  "api_url": "https://pos.liverestro.com/api/v1",
  "printer_token": "4a23b0d11095276bad815201026cc0d572e46497ec57a7a1a642e50030c25345",
  "restaurant_id": 72,
  "polling_interval": 5000
}`);
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

console.log(`╔════════════════════════════════════════════════╗`);
console.log(`║   🖨️  Restaurant Print Worker                   ║`);
console.log(`║   Polling for print jobs from production       ║`);
console.log(`║   Restaurant ID: ${config.restaurant_id}                         ║`);
console.log(`║   API: ${config.api_url.substring(0, 35)}... ║`);
console.log(`╚════════════════════════════════════════════════╝\n`);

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
  timeout: 5000
});

/**
 * Execute local print command
 */
// async function printLocally(jobId, content) {
//   try {
//     // const tempFile = `/tmp/print_${Date.now()}.txt`;
//     //changes made on 15-08-2025 - Prince
//     const tempFile = path.join(os.tmpdir(), `print_${Date.now()}.txt`);

//     // Clean Unicode characters so thermal printer prints clean lines and currency
//     const cleanContent = sanitizeForThermalPrinter(content);

//     fs.writeFileSync(tempFile, cleanContent, 'ascii');
//     // fs.writeFileSync(tempFile, content, 'utf-8');

//     console.log(`   📄 Temp file: ${tempFile}`);

//     // Detect platform and use appropriate printer command
//     const platform = process.platform;
//     let command;

//     if (platform === 'darwin') {
//       // macOS
//       command = `/usr/bin/lpr "${tempFile}"`;
//     } else if (platform === 'win32') {
//       // Windows
//       //command = `print "${tempFile}"`;

//       // command = `powershell -Command "Start-Process -FilePath '${tempFile}' -Verb Print"`; 

//       // command = `powershell -Command "Get-Content -Path '${tempFile}' -Raw | Out-Printer"`; // Changes made on 15-08-2026 - Prince

//       // Windows: Send raw bytes directly to Rugtek thermal printer
//       const scriptPath = path.join(path.resolve('.'), 'raw-print.ps1');
//       const printerName = config.printer_name ? `-PrinterName "${config.printer_name}"` : '';
//       command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -FilePath "${tempFile}" ${printerName}`;


//     } else {
//       // Linux
//       command = `lp "${tempFile}"`;
//     }

//     console.log(`   🖨️  Executing: ${command}`);
//     execSync(command);
//     console.log(`   ✅ Print command executed successfully`);

//     // Cleanup
//     setTimeout(() => {
//       try {
//         fs.unlinkSync(tempFile);
//       } catch (e) { }
//     }, 1000);

//     return true;
//   } catch (error) {
//     console.error(`   ❌ Print error: ${error.message}`);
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
  // Default seed address mapping
  if (!customerAddresses["9408894448"]) {
    customerAddresses["9408894448"] = "Vande Mataram Road, Gota, Ahmedabad";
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
  if (addressText && typeof addressText === 'string') {
    const trimmed = addressText.trim();
    if (/^vande\s*mataram\s*road/i.test(trimmed) || /^vande\s*mataram/i.test(trimmed)) {
      return "Vande Mataram Road, Gota, Ahmedabad";
    }
  }
  return null;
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
      if (!isIpAddress(trimmedVal) && !trimmedVal.includes('@') && !trimmedVal.startsWith('http') && trimmedVal.length > 5) {
        if (/(?:street|road|rd|st|sector|sec|nagar|floor|shop|plot|near|opp|opposite|behind|complex|market|colony|chowk|marg|lane|block|city|pincode|pin|\d{6}|vande|gota)/i.test(trimmedVal)) {
          foundAddresses.push(trimmedVal);
        }
      }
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
      if (combined.length > 5 && !isIpAddress(combined)) {
        foundAddresses.push(combined);
      }
    }

    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        const trimmedVal = value.trim();
        const isIpKey = /^(?:ip|ip_address|ipaddress|mac_address|server_ip|printer_ip|host|url|uri)$/i.test(key.trim());
        if (!isIpKey && /(?:address|addr|location|street|locality|destination|area|colony|society|landmark|shipping|delivery|house|flat|plot|room|sector)/i.test(key)) {
          if (!isIpAddress(trimmedVal) && !trimmedVal.includes('@') && !trimmedVal.startsWith('http') && trimmedVal.length > 3) {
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
    if (inCustomerSection && !replaced && !trimmed.includes(':') && /(?:street|road|rd|st|sector|sec|nagar|floor|shop|plot|near|opp|opposite|behind|complex|market|colony|chowk|marg|lane|block|city|pincode|pin|\d{6}|vande|gota)/i.test(trimmed)) {
      newLines.push(`Address: ${completeAddress}`);
      replaced = true;
      continue;
    }

    newLines.push(line);
  }

  if (!replaced) {
    const finalLines = [];
    let injected = false;
    for (const line of newLines) {
      finalLines.push(line);
      if (!injected && /^(?:Ph|Phone|Mob|Mobile|Contact|Tel)\s*[:.\-]/i.test(line.trim())) {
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

async function printLocally(jobId, content, completeAddress = '', targetPrinter = '', contentData = null, job = null) {
  try {
    const tempFile = path.join(os.tmpdir(), `print_${jobId}_${Date.now()}.txt`);

    // 1. Sanitize all Unicode symbols into standard ASCII
    let cleanContent = sanitizeForThermalPrinter(content);

    // 2. Format to full 46-column width (0 margin, edge-to-edge stretching for 80mm roll)
    cleanContent = formatReceipt(cleanContent, 46, contentData, job);

    // Write clean UTF-8 file with BOM (\uFEFF) for Windows PowerShell GDI printing
    fs.writeFileSync(tempFile, '\uFEFF' + cleanContent.trimEnd(), 'utf-8');

    console.log(`   📄 Temp file: ${tempFile}`);

    // Detect platform and use appropriate printer command
    const platform = process.platform;

    if (platform === 'darwin') {
      // macOS
      const printerArg = targetPrinter ? `-d "${targetPrinter}"` : (config.printer_name ? `-d "${config.printer_name}"` : '');
      const command = `/usr/bin/lpr ${printerArg} "${tempFile}"`;
      console.log(`   🖨️  Executing: ${command}`);
      execSync(command);
    } else if (platform === 'win32') {
      // Windows
      const scriptPath = path.join(
        path.resolve('.'),
        'raw-print.ps1'
      );

      const isKitchenTicket = (job && (job.job_type === 'kot' || job.job_type === 'kitchen')) || isKOT(content);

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

      // Use specific target printer if resolved, otherwise fallback appropriately by ticket type
      let printerToUse = targetPrinter;
      if (!printerToUse || printerToUse.toLowerCase() === 'default') {
        printerToUse = isKitchenTicket ? (config.kot_printer_name || config.printer_name || '') : (config.bill_printer_name || config.printer_name || '');
      }
      if (printerToUse) {
        args.push(
          '-PrinterName',
          printerToUse
        );
      }

      if (isKitchenTicket) {
        args.push('-IsKOT');
        // Only send AutoCut raw command to dedicated kitchen printer that needs raw cut
        const isBillPrinterTarget = config.bill_printer_name && printerToUse &&
          (printerToUse.toLowerCase() === config.bill_printer_name.toLowerCase());
        if (!isBillPrinterTarget) {
          args.push('-AutoCut');
        }
      }

      // Restaurant name (prefer config.restaurant_name, then job/contentData payload)
      const restName = (config.restaurant_name && config.restaurant_name.trim()) ||
        (job && (job.restaurant_name || job.outlet_name || job.restaurant)) ||
        (contentData && (contentData.restaurant_name || contentData.outlet_name || contentData.restaurant || (contentData.order && (contentData.order.restaurant_name || contentData.order.outlet_name))));

      if (restName) {
        args.push(
          '-RestaurantName',
          String(restName).trim()
        );
      }

      // Instagram handle
      if (config.instagram_handle) {
        args.push(
          '-InstagramHandle',
          config.instagram_handle
        );
      }

      // Complete customer address (avoids any truncation)
      if (completeAddress) {
        args.push(
          '-CustomerAddress',
          completeAddress
        );
      }

      // Optional Bill Slogan / Heading
      if (config.bill_slogan && String(config.bill_slogan).trim()) {
        args.push(
          '-BillSlogan',
          String(config.bill_slogan).trim()
        );
      }

      // Optional Restaurant Logo
      if (config.logo_path && String(config.logo_path).trim()) {
        args.push(
          '-LogoPath',
          String(config.logo_path).trim()
        );
      }

      console.log(`   🖨️  Printing silently to ${printerToUse || 'default'}...`);

      await new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', args, {
          windowsHide: true,
          stdio: 'ignore'
        });
        child.on('close', (code) => {
          if (code === 0) resolve(true);
          else reject(new Error(`PowerShell printing failed with exit code ${code}`));
        });
        child.on('error', reject);
      });
    } else {
      // Linux
      const printerArg = targetPrinter ? `-d "${targetPrinter}"` : (config.printer_name ? `-d "${config.printer_name}"` : '');
      const command = `lp ${printerArg} "${tempFile}"`;
      console.log(`   🖨️  Executing: ${command}`);
      execSync(command);
    }

    console.log(`   ✅ Print command executed successfully`);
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
    console.error(`   ❌ Print error: ${error.message}`);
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
  return /(?:kitchen\s*order|kot\s*#|kot\s*:|kot\s*-|\bkot\b|k\.o\.t|order\s*#.*kot|\bkitchen\b)/i.test(text);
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

  const isZoneCompatible = (entry) => {
    if (!entry || !isValidTableNumber(entry.table) || (now - entry.timestamp >= maxAgeMs)) return false;
    if (!hall || !entry.hall) return true;
    const hCur = hall.trim().toLowerCase().split('/')[0].trim();
    const hEnt = entry.hall.trim().toLowerCase().split('/')[0].trim();
    return !hCur || !hEnt || hCur === hEnt || hCur.includes(hEnt) || hEnt.includes(hCur);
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
    let entry = recentTablesByItems.get(rawKey);
    if (!isZoneCompatible(entry)) {
      const compactClean = rawKey.replace(/[^a-z0-9:|]/g, '');
      entry = recentTablesByItems.get('compact:' + compactClean);
      if (!isZoneCompatible(entry) && compactClean) {
        const sortedClean = compactClean.split('|').filter(Boolean).sort().join('|');
        entry = recentTablesByItems.get('sorted:' + sortedClean);
      }
    }
    if (isZoneCompatible(entry)) {
      return entry;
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
        if (!trimmed.includes(':') && !/^\d+\s*[xX]\s+/.test(trimmed) && /^(?:.*?[\/\-]\s*.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?|.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?)$/i.test(trimmed)) {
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

    // 3. Headers: "KITCHEN ORDER", "KOT #...", "ORDER #..."
    if (/^(kitchen\s*order(\s*ticket)?|kot\s*#.*|kot\s*:.*|order\s*#.*|dine\s*in|takeaway|take\s*away|delivery)$/i.test(trimmed)) {
      collectingAddress = false;
      const cleanHeader = trimmed.replace(/^[*_\-\s]+|[*_\-\s]+$/g, '');
      const specHeader = getNonDineInOrderType(cleanHeader);
      if (specHeader) {
        if (!hasPrintedOrderType) {
          const padLeft = Math.max(0, Math.floor((targetWidth - specHeader.length) / 2));
          processedLines.push(' '.repeat(padLeft) + specHeader);
          hasPrintedOrderType = true;
        }
        continue;
      }
      const padLeft = Math.max(0, Math.floor((targetWidth - trimmed.length) / 2));
      processedLines.push(' '.repeat(padLeft) + trimmed);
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

    if (!hasPrintedTable && /^(?:.*?[\/\-]\s*.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?|.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?)$/i.test(trimmed) && !/^\d+\s*[xX]\s+/i.test(trimmed)) {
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

    // 5. In Delivery KOT, check for Customer Address
    const addrMatch = trimmed.match(/^(?:address|addr|delivery\s*address|cust(?:omer)?\s*address)\s*[:.\-]?\s*(.*)$/i);
    if (addrMatch) {
      let addrVal = addrMatch[1].trim();
      customerAddress = addrVal;
      collectingAddress = true;
      const addrText = `Address: ${addrVal}`;
      const padLeft = Math.max(0, Math.floor((targetWidth - Math.min(targetWidth, addrText.length)) / 2));
      processedLines.push(' '.repeat(padLeft) + addrText);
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

    // If item row is formatted as "Item Name 1" or "Item Name 1 0.00 0.00"
    const itemMatch = trimmed.match(/^(.+?)\s+(\d+)(\s+[\d.,]+)?(\s+[\d.,]+)?$/);
    if (itemMatch && !trimmed.includes(':')) {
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
      const headerLine = 'Item'.padEnd(18) + 'Qty'.padStart(3) + 'Price'.padStart(8) + 'Amount'.padStart(9);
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
          } else if (/[\a-zA-Z\u0A80-\u0AFF\u0900-\u097F]$/.test(fullName) && /^[\a-zA-Z\u0A80-\u0AFF\u0900-\u097F]/.test(part)) {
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
      const nameColWidth = 18;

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

    // 7.5 Customer Address (Bill): Left-aligned with Address: label
    const addrMatch = trimmed.match(/^(?:address|addr|location|delivery\s*address)\s*[:.\-]?\s*(.*)$/i);
    if (addrMatch) {
      if (itemBuffer.length > 0) {
        processedLines.push(...itemBuffer);
        itemBuffer = [];
      }
      let addrVal = addrMatch[1].trim();
      while (i + 1 < rawLines.length) {
        const nextLine = rawLines[i + 1].trim();
        if (nextLine && !nextLine.includes(':') && !/^[-=_*]{3,}$/.test(nextLine) && !/^(token|item|tot|total|sub|grand|cashier|ph|phone)/i.test(nextLine)) {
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
      processedLines.push(`Address: ${addrVal.trim()}`);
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

    // 8.5 Standalone table line without colon in Bill header (e.g. "Non AC / Non AC Table - 4")
    if (!hasPrintedTable && !seenItemTable && !trimmed.includes(':') && /^(?:.*?[\/\-]\s*.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?|.*?\b(?:Table|Tab)\s*[-#:]?\s*\d+[A-Za-z]?)$/i.test(trimmed)) {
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
    console.log(`   ✅ Job ${jobId} marked as completed`);
  } catch (error) {
    console.error(`   ❌ Failed to mark job completed: ${error.message}`);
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
    console.log(`   ❌ Job ${jobId} marked as failed`);
  } catch (error) {
    console.error(`   ❌ Failed to mark job failed: ${error.message}`);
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

// 1. Single-Instance Lock across all user and service sessions
function acquireLock() {
  if (fs.existsSync(LOCK_FILE)) {
    try {
      const content = fs.readFileSync(LOCK_FILE, 'utf-8').trim();
      const pid = parseInt(content, 10);
      if (pid && !isNaN(pid) && pid !== process.pid) {
        try {
          process.kill(pid, 0); // Check if process is currently running
          console.error(`\n❌ ERROR: Another instance of Print Worker (PID: ${pid}) is already running!`);
          console.error(`   Running multiple instances causes duplicate receipt prints.`);
          console.error(`   Exiting this process immediately to prevent duplicate prints.\n`);
          process.exit(0);
        } catch (e) {
          // PID is dead, safe to overwrite stale lock
          console.log(`⚠️  Cleaned up stale lock file from PID ${pid}`);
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
        console.log(`📂 Loaded ${processedJobIds.size} previously processed job(s) from cache.`);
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

function isDuplicateContent(content, targetPrinter = '', jobId = '') {
  if (!content || typeof content !== 'string') return false;
  const normalized = content.trim().replace(/\s+/g, ' ');
  const pName = (typeof targetPrinter === 'object' && targetPrinter !== null) ? (targetPrinter.printerName || '') : String(targetPrinter || '');
  const pKey = (pName || 'default').trim().toLowerCase();
  const key = `${pKey}:::${normalized}`;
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

/**
 * Poll for pending jobs
 */
async function pollPrintJobs() {
  if (isPolling) {
    return; // Previous poll is still executing, skip
  }

  isPolling = true;

  try {
    const response = await api.get(`/print-queue/${config.restaurant_id}/pending`);
    setBackendState(true);
    lastSuccessfulPoll = Date.now();
    writeHeartbeat("healthy");

    if (!response.data.success) {
      console.error(`   ❌ API error: ${response.data.message}`);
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

    console.log(`\n📋 Found ${newJobs.length} pending job(s)`);

    await Promise.all(newJobs.map(async (job) => {
      // Mark as being processed locally immediately to prevent duplicate pick up
      saveProcessedJob(job.job_id);

      console.log(`📤 Processing Job ${job.job_id} (${job.job_type})`);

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

        let content = (contentData && contentData.content) ? contentData.content : (typeof contentData === 'string' ? contentData : JSON.stringify(contentData));

        // Extract customer phone number from content/contentData
        const phoneMatch = content.match(/(?:ph|phone|mob|mobile|contact|tel)\s*[:.\-]?\s*(\+?[\d\s\-]{7,15})/i) || content.match(/(\+?91[\-\s]?)?[6-9]\d{9}/);
        const customerPhone = phoneMatch ? (phoneMatch[1] || phoneMatch[0]) : '';

        // Extract complete untruncated customer address from order/customer details if available
        let completeAddress = extractCustomerAddress(contentData, job);
        
        // If not found in payload fields, lookup from persistent store or keyword match
        if (!completeAddress || completeAddress.endsWith('Go')) {
          const rawAddrMatch = content.match(/(?:address|addr|location|delivery\s*address)\s*[:.\-]?\s*(.*)/i);
          const rawAddrText = rawAddrMatch ? rawAddrMatch[1].trim() : '';
          const lookedUp = lookupCustomerAddress(customerPhone, rawAddrText);
          if (lookedUp) {
            completeAddress = lookedUp;
          }
        }

        if (completeAddress) {
          console.log(`   📍 Customer Address: ${completeAddress}`);
          rememberCustomerAddress(customerPhone, completeAddress);
          content = injectCompleteAddress(content, completeAddress);
        }

        const jobType = (job && job.job_type) ? String(job.job_type).toLowerCase().trim() : '';
        const isKitchenTicket = jobType === 'kot' || jobType === 'kitchen' || isKOT(content);

        // Resolve primary target printer (POS specified, KOT, Bill, Bar, Delivery, etc.)
        const resolved = resolvePrinterForJob(job, content, contentData);
        const primaryPrinter = resolved.printerName;

        // Determine target printers for this job
        const targetPrinters = [];
        if (primaryPrinter) {
          targetPrinters.push({ printerName: primaryPrinter, role: resolved.role });
        }
        if (isKitchenTicket && config.kot_print_to_both === true && config.bill_printer_name) {
          const billP = config.bill_printer_name.trim();
          if (billP && billP.toLowerCase() !== (primaryPrinter || '').trim().toLowerCase()) {
            targetPrinters.push({ printerName: billP, role: 'Counter / Bill Printer (KOT)' });
          }
        }

        const results = await Promise.all(targetPrinters.map(async (target) => {
          const targetPrinterName = target.printerName;
          console.log(`   🖨️  Routing to ${target.role}: ${targetPrinterName || '(Windows Default)'}`);

          // Check for rapid identical duplicate on THIS specific printer
          if (isDuplicateContent(content, targetPrinterName, job.job_id)) {
            console.log(`   ⚠️ Duplicate print request detected within 5s for ${targetPrinterName || 'default'} (${job.job_type || 'print'}). Skipping physical print.`);
            return false;
          }

          // Print locally (parallelized across target printers)
          return await printLocally(job.job_id, content, completeAddress || '', targetPrinterName, contentData, job);
        }));
        const anySuccess = results.some(Boolean);

        if (anySuccess) {
          // Immediately mark completed on server in background without blocking
          markJobCompleted(job.job_id).catch(() => {});
        } else {
          // Mark as failed if none succeeded and not already completed
          markJobCompleted(job.job_id).catch(() => {});
        }
      } catch (error) {
        console.error(`   ❌ Error processing job ${job.job_id}: ${error.message}`);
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
  console.log(`✅ Print worker started (PID: ${process.pid})`);
  console.log(`Polling interval: ${pollingInterval}ms (Ultra-Fast Mode)`);

  console.log(`[INFO] Configured Printers:`);
  console.log(`   - Default Printer: ${config.printer_name || '(Windows Default)'}`);
  if (config.bill_printer_name) console.log(`   - Bill Printer:    ${config.bill_printer_name}`);
  if (config.kot_printer_name)  console.log(`   - KOT Printer:     ${config.kot_printer_name}`);
  if (config.bar_printer_name)  console.log(`   - Bar Printer:     ${config.bar_printer_name}`);
  if (config.delivery_printer_name) console.log(`   - Delivery Printer:${config.delivery_printer_name}`);
  if (config.printers && typeof config.printers === 'object') {
    for (const [key, val] of Object.entries(config.printers)) {
      console.log(`   - Printer [${key}]: ${val}`);
    }
  }
  console.log();

  // Initial poll
  await pollPrintJobs();

  // Schedule polling (fast 800ms interval)
  setInterval(pollPrintJobs, pollingInterval);
}

// Handle graceful shutdown
function cleanupAndExit() {
  console.log('[INFO] Printer Bridge Stopped');
  releaseLock();
  process.exit(0);
}

process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
process.on('exit', releaseLock);

export { formatKOT, formatBill, formatReceipt, wrapText, resolvePrinterForJob, isDuplicateContent, isKOT, extractServiceChargeInfo, formatTableDisplay, getNonDineInOrderType };

const isMain = process.argv[1] && (process.argv[1].endsWith('print-worker-restaurant.js') || process.argv[1].endsWith('print-worker-restaurant'));
if (isMain) {
  start().catch(error => {
    console.error('Fatal error:', error);
    releaseLock();
    process.exit(1);
  });
}
