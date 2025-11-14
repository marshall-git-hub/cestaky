// Script to rename documents in the accessCodes collection
// 
// Usage:
//   1. Install dependencies: npm install
//   2. Download service account key from Firebase Console → Project settings → Service accounts
//   3. Save it as serviceAccountKey.json in the project root
//   4. Update OLD_PREFIX and NEW_PREFIX constants below
//   5. Run: node change_password.js
//
// Match Modes:
//   - 'prefix': Matches documents whose ID starts with OLD_PREFIX
//   - 'contains': Matches documents whose ID contains OLD_PREFIX anywhere
//   - 'exact': Matches documents whose ID exactly equals OLD_PREFIX
//
// Note: This script requires Firebase Admin SDK and a service account key

const admin = require('firebase-admin');

// Configuration - modify these values
const OLD_PREFIX = "Bil Martin";  // Old prefix/pattern to match (e.g., "oldPrefix" or "oldFolder/")
const NEW_PREFIX = "4321";  // New prefix/pattern to use (e.g., "newPrefix" or "newFolder/")

// Match mode: 'prefix' = only match at start, 'contains' = match anywhere in ID, 'exact' = exact match
const MATCH_MODE = 'prefix';  // Options: 'prefix', 'contains', 'exact'

// Initialize Firebase Admin SDK
// Option 1: Use service account key file (recommended for local scripts)
// Download your service account key from Firebase Console → Project settings → Service accounts
// Make sure to add serviceAccountKey.json to .gitignore!
let serviceAccount;
try {
  serviceAccount = require('./serviceAccountKey.json');
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId: 'cestaky-b9dbd' // Your project ID
  });
} catch (error) {
  // Option 2: Use environment variables (recommended for production)
  // Set GOOGLE_APPLICATION_CREDENTIALS environment variable to path of service account key
  // Or use Application Default Credentials
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId: 'cestaky-b9dbd'
    });
  } else {
    console.error('Error: Could not initialize Firebase Admin SDK.');
    console.error('Please either:');
    console.error('1. Place serviceAccountKey.json in the project root, or');
    console.error('2. Set GOOGLE_APPLICATION_CREDENTIALS environment variable');
    process.exit(1);
  }
}

const db = admin.firestore();

/**
 * Main function to rename documents in accessCodes collection
 */
async function renameAccessCodeDocuments() {
  try {
    console.log('Starting document rename process...');
    console.log(`Old prefix: ${OLD_PREFIX}`);
    console.log(`New prefix: ${NEW_PREFIX}`);
    
    // Get all documents from accessCodes collection
    const accessCodesRef = db.collection('accessCodes');
    const snapshot = await accessCodesRef.get();
    
    if (snapshot.empty) {
      console.log('No documents found in accessCodes collection.');
      return;
    }
    
    console.log(`Found ${snapshot.size} document(s) in accessCodes collection.`);
    
    const batch = db.batch();
    let renameCount = 0;
    const operations = [];
    
    // Process each document
    snapshot.forEach((doc) => {
      const oldDocId = doc.id;
      const docData = doc.data();
      
      // Check if document ID matches the pattern
      let shouldRename = false;
      let newDocId = oldDocId;
      
      if (MATCH_MODE === 'prefix') {
        shouldRename = oldDocId.startsWith(OLD_PREFIX);
        if (shouldRename) {
          newDocId = oldDocId.replace(OLD_PREFIX, NEW_PREFIX);
        }
      } else if (MATCH_MODE === 'contains') {
        shouldRename = oldDocId.includes(OLD_PREFIX);
        if (shouldRename) {
          newDocId = oldDocId.replace(OLD_PREFIX, NEW_PREFIX);
        }
      } else if (MATCH_MODE === 'exact') {
        shouldRename = oldDocId === OLD_PREFIX;
        if (shouldRename) {
          newDocId = NEW_PREFIX;
        }
      }
      
      if (shouldRename) {
        console.log(`Renaming: ${oldDocId} → ${newDocId}`);
        
        // Create new document with new ID
        const newDocRef = accessCodesRef.doc(newDocId);
        batch.set(newDocRef, docData);
        
        // Delete old document
        const oldDocRef = accessCodesRef.doc(oldDocId);
        batch.delete(oldDocRef);
        
        operations.push({
          oldId: oldDocId,
          newId: newDocId,
          data: docData
        });
        
        renameCount++;
      }
    });
    
    if (renameCount === 0) {
      console.log('No documents found matching the old prefix. Nothing to rename.');
      return;
    }
    
    // Confirm before proceeding (for safety)
    console.log(`\nReady to rename ${renameCount} document(s).`);
    console.log('Operations to be performed:');
    operations.forEach(op => {
      console.log(`  - ${op.oldId} → ${op.newId}`);
    });
    
    // Execute batch write
    console.log('\nExecuting batch write...');
    await batch.commit();
    
    console.log(`\n✅ Successfully renamed ${renameCount} document(s)!`);
    console.log('Migration completed.');
    
  } catch (error) {
    console.error('❌ Error during rename process:', error);
    throw error;
  }
}

/**
 * Alternative: Process documents one by one (safer for large datasets)
 */
async function renameAccessCodeDocumentsSafely() {
  try {
    console.log('Starting safe document rename process (one by one)...');
    console.log(`Old prefix: ${OLD_PREFIX}`);
    console.log(`New prefix: ${NEW_PREFIX}`);
    
    const accessCodesRef = db.collection('accessCodes');
    const snapshot = await accessCodesRef.get();
    
    if (snapshot.empty) {
      console.log('No documents found in accessCodes collection.');
      return;
    }
    
    console.log(`Found ${snapshot.size} document(s) in accessCodes collection.`);
    
    let renameCount = 0;
    
    // Process each document individually
    for (const doc of snapshot.docs) {
      const oldDocId = doc.id;
      const docData = doc.data();
      
      // Check if document ID matches the pattern
      let shouldRename = false;
      let newDocId = oldDocId;
      
      if (MATCH_MODE === 'prefix') {
        shouldRename = oldDocId.startsWith(OLD_PREFIX);
        if (shouldRename) {
          newDocId = oldDocId.replace(OLD_PREFIX, NEW_PREFIX);
        }
      } else if (MATCH_MODE === 'contains') {
        shouldRename = oldDocId.includes(OLD_PREFIX);
        if (shouldRename) {
          newDocId = oldDocId.replace(OLD_PREFIX, NEW_PREFIX);
        }
      } else if (MATCH_MODE === 'exact') {
        shouldRename = oldDocId === OLD_PREFIX;
        if (shouldRename) {
          newDocId = NEW_PREFIX;
        }
      }
      
      if (shouldRename) {
        try {
          console.log(`Processing: ${oldDocId} → ${newDocId}`);
          
          // Create new document
          await accessCodesRef.doc(newDocId).set(docData);
          console.log(`  ✓ Created new document: ${newDocId}`);
          
          // Delete old document
          await accessCodesRef.doc(oldDocId).delete();
          console.log(`  ✓ Deleted old document: ${oldDocId}`);
          
          renameCount++;
        } catch (error) {
          console.error(`  ✗ Error processing ${oldDocId}:`, error.message);
          // Continue with next document
        }
      }
    }
    
    if (renameCount === 0) {
      console.log('No documents found matching the old prefix. Nothing to rename.');
      return;
    }
    
    console.log(`\n✅ Successfully renamed ${renameCount} document(s)!`);
    console.log('Migration completed.');
    
  } catch (error) {
    console.error('❌ Error during rename process:', error);
    throw error;
  }
}

// Run the script
if (require.main === module) {
  // Choose which function to use:
  // - renameAccessCodeDocuments() - faster, uses batch writes
  // - renameAccessCodeDocumentsSafely() - safer, processes one by one
  
  renameAccessCodeDocuments()
    .then(() => {
      console.log('Script completed successfully.');
      process.exit(0);
    })
    .catch((error) => {
      console.error('Script failed:', error);
      process.exit(1);
    });
}

module.exports = {
  renameAccessCodeDocuments,
  renameAccessCodeDocumentsSafely
};

