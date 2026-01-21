#!/usr/bin/env node

/**
 * restore_memory.js - Restore History Conversation
 * 
 * Usage:
 *   node restore_memory.js --list                    # List restorable active memories
 *   node restore_memory.js --list-all                # List all restorable memories (incl. archived)
 *   node restore_memory.js <memory-id>               # Restore specific memory, output JSON
 *   node restore_memory.js --conversation <conv-id>  # Restore complete conversation (merge fragments)
 *   node restore_memory.js --help                    # Show help
 * 
 * Features:
 *   1. List all memories with messages.json (restorable)
 *   2. Read specified memory's messages.json, output for system restore
 *   3. Restore complete conversation: merge all fragments with same conversationId
 * 
 * Output format (JSON):
 *   Single memory:
 *   {
 *     "success": true,
 *     "memoryId": "mem-20260118-143000",
 *     "topic": "Discussion topic...",
 *     "messages": [{ "role": "user", "text": "...", "timestamp": "..." }],
 *     "isArchived": false
 *   }
 *   
 *   Complete conversation:
 *   {
 *     "success": true,
 *     "conversationId": "conv-20260118-160000",
 *     "memories": [{ "memoryId": "...", "topic": "...", "messageCount": 5 }],
 *     "messages": [...],
 *     "totalCount": 8
 *   }
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { getConfig, ensureDataDir, getApiUrl } = require('./paths');

// Config (from paths.js)
const CONFIG = getConfig();

/**
 * Extract topic from summary.md
 */
function extractTopic(summaryPath) {
  if (!fs.existsSync(summaryPath)) {
    return 'Unknown topic';
  }
  
  try {
    const content = fs.readFileSync(summaryPath, 'utf8');
    const titleMatch = content.match(/^# Conversation Memory：(.+)$/m) || 
                       content.match(/^# 对话记忆：(.+)$/m);
    return titleMatch ? titleMatch[1].trim() : 'Unknown topic';
  } catch (e) {
    return 'Unknown topic';
  }
}

/**
 * Extract timestamp from memory ID
 */
function extractTimestamp(memoryId) {
  const match = memoryId.match(/mem-(\d{8})-(\d{6})/);
  if (match) {
    const dateStr = match[1];
    const timeStr = match[2];
    return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}T${timeStr.slice(0, 2)}:${timeStr.slice(2, 4)}:${timeStr.slice(4, 6)}`;
  }
  return '';
}

/**
 * Get single memory info
 */
function getMemoryInfo(memoryDir, isArchived) {
  const id = path.basename(memoryDir);
  const messagesPath = path.join(memoryDir, CONFIG.messagesFile);
  const summaryPath = path.join(memoryDir, 'summary.md');
  
  // Check if has messages.json (supports restore)
  const canRestore = fs.existsSync(messagesPath);
  
  let messageCount = 0;
  let conversationId = null;
  
  if (canRestore) {
    try {
      const data = JSON.parse(fs.readFileSync(messagesPath, 'utf8'));
      
      // Support two formats:
      // New format: { meta: {...}, messages: [...] }
      // Old format: [...] (direct message array)
      if (Array.isArray(data)) {
        messageCount = data.length;
      } else if (data.messages && Array.isArray(data.messages)) {
        messageCount = data.messages.length;
        conversationId = data.meta?.conversationId || null;
      }
    } catch (e) {
      // Ignore parse errors
    }
  }
  
  return {
    id,
    topic: extractTopic(summaryPath),
    timestamp: extractTimestamp(id),
    messageCount,
    conversationId,
    isArchived,
    canRestore
  };
}

/**
 * Get all memories from directory
 */
function getMemoriesFromDir(dir, isArchived) {
  const fullDir = path.join(CONFIG.memoriesDir, dir);
  
  if (!fs.existsSync(fullDir)) {
    return [];
  }
  
  return fs.readdirSync(fullDir)
    .filter(name => name.startsWith('mem-'))
    .map(name => getMemoryInfo(path.join(fullDir, name), isArchived))
    .sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * List restorable memories
 */
function listMemories(includeArchived = false) {
  ensureDataDir();
  
  const activeMemories = getMemoriesFromDir(CONFIG.activeDir, false);
  const archiveMemories = includeArchived ? getMemoriesFromDir(CONFIG.archiveDir, true) : [];
  
  const allMemories = [...activeMemories, ...archiveMemories];
  const restorableMemories = allMemories.filter(m => m.canRestore);
  
  if (restorableMemories.length === 0) {
    console.log('No restorable memories (requires messages.json file)');
    console.log('');
    console.log('Tip: Only newly saved memories contain messages.json, older memories do not support restore.');
    return;
  }
  
  console.log(`Restorable memories (${restorableMemories.length} total):\n`);
  
  // Group by conversationId
  const convGroups = {};
  restorableMemories.forEach(mem => {
    if (mem.conversationId) {
      if (!convGroups[mem.conversationId]) {
        convGroups[mem.conversationId] = [];
      }
      convGroups[mem.conversationId].push(mem.id);
    }
  });
  
  restorableMemories.forEach((mem, index) => {
    const locationLabel = mem.isArchived ? '[Archived]' : '[Active]';
    console.log(`${index + 1}. ${locationLabel} ${mem.id}`);
    console.log(`   Topic: ${mem.topic}`);
    console.log(`   Messages: ${mem.messageCount}`);
    if (mem.conversationId) {
      const groupCount = convGroups[mem.conversationId]?.length || 1;
      const groupLabel = groupCount > 1 ? ` (${groupCount} fragments total)` : '';
      console.log(`   Conversation ID: ${mem.conversationId}${groupLabel}`);
    }
    console.log('');
  });
  
  // Show count of non-restorable memories
  const notRestorableCount = allMemories.length - restorableMemories.length;
  if (notRestorableCount > 0) {
    console.log(`${notRestorableCount} additional memories do not support restore (missing messages.json)`);
  }
}

/**
 * Restore specific memory
 */
function restoreMemory(memoryId) {
  ensureDataDir();
  
  if (!memoryId) {
    outputError('Memory ID is required');
    return;
  }
  
  // First search in active memories
  let memoryDir = path.join(CONFIG.memoriesDir, CONFIG.activeDir, memoryId);
  let isArchived = false;
  
  if (!fs.existsSync(memoryDir)) {
    // Search in archived memories
    memoryDir = path.join(CONFIG.memoriesDir, CONFIG.archiveDir, memoryId);
    isArchived = true;
    
    if (!fs.existsSync(memoryDir)) {
      outputError(`Memory not found: ${memoryId}`);
      return;
    }
  }
  
  const messagesPath = path.join(memoryDir, CONFIG.messagesFile);
  
  // Check if has messages.json
  if (!fs.existsSync(messagesPath)) {
    outputError('This memory does not have messages.json (saved before this feature was added)');
    return;
  }
  
  try {
    const content = fs.readFileSync(messagesPath, 'utf8');
    const data = JSON.parse(content);
    
    // Support two formats
    let messages;
    let conversationId = null;
    
    if (Array.isArray(data)) {
      messages = data;
    } else if (data.messages && Array.isArray(data.messages)) {
      messages = data.messages;
      conversationId = data.meta?.conversationId || null;
    } else {
      outputError('Invalid messages format');
      return;
    }
    
    // Get topic
    const summaryPath = path.join(memoryDir, 'summary.md');
    const topic = extractTopic(summaryPath);
    
    // Output JSON result
    const result = {
      success: true,
      memoryId,
      topic,
      messages,
      conversationId,
      isArchived
    };
    
    console.log(JSON.stringify(result, null, 2));
    
  } catch (error) {
    outputError(error.message);
  }
}

/**
 * Send HTTP GET request
 * @param {string} url Request URL
 * @returns {Promise<Object>} Response data
 */
function httpGet(url) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      timeout: 30000
    };
    
    const req = http.request(options, (res) => {
      let body = '';
      
      res.on('data', (chunk) => {
        body += chunk;
      });
      
      res.on('end', () => {
        try {
          const result = JSON.parse(body);
          resolve(result);
        } catch (e) {
          reject(new Error(`Failed to parse response: ${body}`));
        }
      });
    });
    
    req.on('error', (e) => {
      if (e.code === 'ECONNREFUSED') {
        reject(new Error('API_UNAVAILABLE'));
      } else {
        reject(e);
      }
    });
    
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
    
    req.end();
  });
}

/**
 * Restore complete conversation locally (not dependent on API)
 * @param {string} conversationId Conversation ID
 */
function restoreConversationLocal(conversationId) {
  ensureDataDir();
  
  const allMemories = [
    ...getMemoriesFromDir(CONFIG.activeDir, false),
    ...getMemoriesFromDir(CONFIG.archiveDir, true)
  ];
  
  // Filter memories matching conversationId
  const matchingMemories = allMemories.filter(m => m.conversationId === conversationId && m.canRestore);
  
  if (matchingMemories.length === 0) {
    return { success: false, error: `No memories found for conversation: ${conversationId}` };
  }
  
  // Sort by time (oldest first)
  matchingMemories.sort((a, b) => a.id.localeCompare(b.id));
  
  // Merge all messages
  const allMessages = [];
  const memoryDetails = [];
  
  for (const mem of matchingMemories) {
    const memoryDir = mem.isArchived 
      ? path.join(CONFIG.memoriesDir, CONFIG.archiveDir, mem.id)
      : path.join(CONFIG.memoriesDir, CONFIG.activeDir, mem.id);
    
    const messagesPath = path.join(memoryDir, CONFIG.messagesFile);
    
    try {
      const data = JSON.parse(fs.readFileSync(messagesPath, 'utf8'));
      
      let messages;
      if (Array.isArray(data)) {
        messages = data;
      } else if (data.messages && Array.isArray(data.messages)) {
        messages = data.messages;
      } else {
        continue;
      }
      
      allMessages.push(...messages);
      memoryDetails.push({
        memoryId: mem.id,
        topic: mem.topic,
        messageCount: messages.length,
        isArchived: mem.isArchived
      });
    } catch (e) {
      // Ignore read errors
    }
  }
  
  return {
    success: true,
    conversationId,
    memories: memoryDetails,
    messages: allMessages,
    totalCount: allMessages.length
  };
}

/**
 * Restore complete conversation (merge all fragments)
 * @param {string} conversationId Conversation ID
 */
async function restoreConversation(conversationId) {
  if (!conversationId) {
    outputError('Conversation ID is required');
    return;
  }
  
  // Try API first
  try {
    const apiUrl = getApiUrl(`/conversation/${conversationId}/messages`);
    const result = await httpGet(apiUrl);
    
    if (result.success) {
      console.log(JSON.stringify(result, null, 2));
      return;
    } else {
      // API returned error, try local method
      const localResult = restoreConversationLocal(conversationId);
      console.log(JSON.stringify(localResult, null, 2));
    }
  } catch (error) {
    if (error.message === 'API_UNAVAILABLE') {
      // API unavailable, use local method
      const localResult = restoreConversationLocal(conversationId);
      console.log(JSON.stringify(localResult, null, 2));
    } else {
      outputError(error.message);
    }
  }
}

/**
 * Output error JSON
 */
function outputError(message) {
  const result = {
    success: false,
    error: message
  };
  console.log(JSON.stringify(result, null, 2));
}

/**
 * Show help message
 */
function showHelp() {
  console.log('restore_memory.js - Restore History Conversation');
  console.log('');
  console.log('Usage:');
  console.log('  node restore_memory.js --list                    List restorable active memories');
  console.log('  node restore_memory.js --list-all                List all restorable memories (incl. archived)');
  console.log('  node restore_memory.js <memory-id>               Restore specific memory fragment, output JSON');
  console.log('  node restore_memory.js --conversation <conv-id>  Restore complete conversation (merge fragments)');
  console.log('  node restore_memory.js --help                    Show help');
  console.log('');
  console.log('Examples:');
  console.log('  node restore_memory.js --list');
  console.log('  node restore_memory.js mem-20260118-143000');
  console.log('  node restore_memory.js --conversation conv-20260118-160000');
  console.log('');
  console.log('Notes:');
  console.log('  The same conversation round (from start to /clear) may be saved multiple');
  console.log('  times as multiple memory fragments. These fragments share the same');
  console.log('  conversationId. Use --conversation option to merge and restore all');
  console.log('  fragments from the same conversation round.');
  console.log('');
  console.log('  Only memories with messages.json can be restored.');
  console.log('  Older memories (without messages.json) cannot be restored.');
}

// Main function
async function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0 || args[0] === '--help') {
    showHelp();
    return;
  }
  
  if (args[0] === '--list') {
    listMemories(false);
    return;
  }
  
  if (args[0] === '--list-all') {
    listMemories(true);
    return;
  }
  
  if (args[0] === '--conversation' || args[0] === '-c') {
    if (!args[1]) {
      outputError('Conversation ID is required. Usage: --conversation <conv-id>');
      return;
    }
    await restoreConversation(args[1]);
    return;
  }
  
  // Restore specific memory
  restoreMemory(args[0]);
}

// Export for other modules
module.exports = { 
  listMemories, 
  restoreMemory,
  restoreConversation,
  restoreConversationLocal,
  getMemoryInfo,
  extractTopic,
  extractTimestamp
};

// If run directly
if (require.main === module) {
  main().catch(err => {
    console.error('Unknown error:', err);
    process.exit(1);
  });
}
