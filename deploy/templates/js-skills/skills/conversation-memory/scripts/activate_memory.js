#!/usr/bin/env node

/**
 * activate_memory.js - Activate Archived Memory
 * 
 * Usage:
 *   node activate_memory.js <memory-name>
 *   node activate_memory.js --list          # List all archived memories
 *   node activate_memory.js --search <keyword>  # Search memories
 * 
 * Features:
 *   1. Move memory from archive/ back to active/
 *   2. Update main skill index
 *   3. Support listing and searching archived memories
 */

const fs = require('fs');
const path = require('path');
const { getConfig, ensureDataDir } = require('./paths');

// Config (from paths.js)
const CONFIG = getConfig();

/**
 * Format date time
 */
function formatDateTime(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

/**
 * Read memory info
 */
function getMemoryInfo(memoryPath) {
  const summaryPath = path.join(memoryPath, 'summary.md');
  
  if (!fs.existsSync(summaryPath)) {
    return null;
  }
  
  const content = fs.readFileSync(summaryPath, 'utf8');
  
  // Extract topic
  const titleMatch = content.match(/^# Conversation Memory：(.+)$/m) ||
                     content.match(/^# 对话记忆：(.+)$/m);
  const topic = titleMatch ? titleMatch[1].trim() : 'Unknown topic';
  
  // Extract keywords
  const keywordsMatch = content.match(/\*\*Keywords\*\*：(.+)$/m) ||
                        content.match(/\*\*关键词\*\*：(.+)$/m);
  const keywords = keywordsMatch ? keywordsMatch[1].trim() : '';
  
  return { topic, keywords };
}

/**
 * Get memory list
 */
function getMemories(dir) {
  const fullDir = path.join(CONFIG.memoriesDir, dir);
  
  if (!fs.existsSync(fullDir)) {
    return [];
  }
  
  return fs.readdirSync(fullDir)
    .filter(name => name.startsWith('mem-'))
    .map(name => {
      const memoryPath = path.join(fullDir, name);
      const stat = fs.statSync(memoryPath);
      const info = getMemoryInfo(memoryPath);
      
      return {
        name,
        path: memoryPath,
        mtime: stat.mtime,
        topic: info ? info.topic : 'Unknown',
        keywords: info ? info.keywords : ''
      };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/**
 * List archived memories
 */
function listArchivedMemories() {
  const memories = getMemories(CONFIG.archiveDir);
  
  if (memories.length === 0) {
    console.log('No archived memories');
    return;
  }
  
  console.log(`Archived memories (${memories.length} total):\n`);
  
  memories.forEach((mem, index) => {
    console.log(`${index + 1}. ${mem.name}`);
    console.log(`   Topic: ${mem.topic}`);
    console.log(`   Modified: ${formatDateTime(mem.mtime)}`);
    if (mem.keywords) {
      const kw = mem.keywords.length > 50 
        ? mem.keywords.substring(0, 50) + '...' 
        : mem.keywords;
      console.log(`   Keywords: ${kw}`);
    }
    console.log('');
  });
}

/**
 * Search memories
 */
function searchMemories(keyword) {
  const activeMemories = getMemories(CONFIG.activeDir);
  const archiveMemories = getMemories(CONFIG.archiveDir);
  const allMemories = [
    ...activeMemories.map(m => ({ ...m, location: 'active' })),
    ...archiveMemories.map(m => ({ ...m, location: 'archive' }))
  ];
  
  const keywordLower = keyword.toLowerCase();
  const results = allMemories.filter(mem => {
    // Search name
    if (mem.name.toLowerCase().includes(keywordLower)) {
      return true;
    }
    // Search topic
    if (mem.topic && mem.topic.toLowerCase().includes(keywordLower)) {
      return true;
    }
    // Search keywords
    if (mem.keywords && mem.keywords.toLowerCase().includes(keywordLower)) {
      return true;
    }
    // Search conversation content
    const conversationPath = path.join(mem.path, 'conversation.md');
    if (fs.existsSync(conversationPath)) {
      const content = fs.readFileSync(conversationPath, 'utf8');
      if (content.toLowerCase().includes(keywordLower)) {
        return true;
      }
    }
    return false;
  });
  
  if (results.length === 0) {
    console.log(`No memories found containing "${keyword}"`);
    return;
  }
  
  console.log(`Search results (${results.length} total):\n`);
  
  results.forEach((mem, index) => {
    const locationLabel = mem.location === 'active' ? '[Active]' : '[Archived]';
    console.log(`${index + 1}. ${locationLabel} ${mem.name}`);
    console.log(`   Topic: ${mem.topic}`);
    if (mem.keywords) {
      const kw = mem.keywords.length > 50 
        ? mem.keywords.substring(0, 50) + '...' 
        : mem.keywords;
      console.log(`   Keywords: ${kw}`);
    }
    console.log('');
  });
}

/**
 * Update main skill index (via API call to backend)
 */
async function updateIndex() {
  try {
    const updateIndexModule = require('./update_index.js');
    console.log('');
    await updateIndexModule.main();
  } catch (err) {
    console.log('');
    console.log('Tip: Index update failed, please ensure DeepSeek Cowork app is running');
    console.log('Or manually run: node scripts/update_index.js');
  }
}

/**
 * Activate memory
 */
async function activateMemory(memoryName) {
  // Ensure data directory structure exists
  ensureDataDir();
  
  const archivePath = path.join(CONFIG.memoriesDir, CONFIG.archiveDir, memoryName);
  const activePath = path.join(CONFIG.memoriesDir, CONFIG.activeDir, memoryName);
  
  // Check if memory is in archive
  if (!fs.existsSync(archivePath)) {
    // Check if already in active directory
    if (fs.existsSync(activePath)) {
      console.log(`Memory ${memoryName} is already active`);
      return;
    }
    
    console.error(`Error: Memory not found ${memoryName}`);
    console.log('');
    console.log('Tip: Use the following command to view archived memories:');
    console.log('  node scripts/activate_memory.js --list');
    process.exit(1);
  }
  
  // Ensure active directory exists
  const activeDir = path.join(CONFIG.memoriesDir, CONFIG.activeDir);
  if (!fs.existsSync(activeDir)) {
    fs.mkdirSync(activeDir, { recursive: true });
  }
  
  // Move memory to active directory
  fs.renameSync(archivePath, activePath);
  
  console.log(`✓ Memory activated: ${memoryName}`);
  console.log(`  From: ${archivePath}`);
  console.log(`  To: ${activePath}`);
  
  // Show memory info
  const info = getMemoryInfo(activePath);
  if (info) {
    console.log(`  Topic: ${info.topic}`);
  }
  
  // Update index (via API)
  await updateIndex();
}

/**
 * Show help message
 */
function showHelp() {
  console.log('activate_memory.js - Activate Archived Memory');
  console.log('');
  console.log('Usage:');
  console.log('  node activate_memory.js <memory-name>     Activate specified memory');
  console.log('  node activate_memory.js --list            List all archived memories');
  console.log('  node activate_memory.js --search <keyword> Search memories');
  console.log('  node activate_memory.js --help            Show help');
}

// Main function
async function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0 || args[0] === '--help') {
    showHelp();
    return;
  }
  
  if (args[0] === '--list') {
    listArchivedMemories();
    return;
  }
  
  if (args[0] === '--search') {
    if (!args[1]) {
      console.error('Error: Please provide search keyword');
      process.exit(1);
    }
    searchMemories(args[1]);
    return;
  }
  
  await activateMemory(args[0]);
}

main().catch(err => {
  console.error('Execution error:', err.message);
  process.exit(1);
});
