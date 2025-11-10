# Firestore Security Rules Deployment

## Important: Deploy Firestore Rules

The application now uses a new database structure (`rides/{driverName}/trips/{tripId}`) instead of the old structure (`drivers/{driverUid}/cestaky/{tripId}`).

**You must deploy the new security rules to Firebase for the application to work.**

## How to Deploy Rules

### Option 1: Using Firebase CLI (Recommended)

1. Install Firebase CLI if you haven't already:
   ```bash
   npm install -g firebase-tools
   ```

2. Login to Firebase:
   ```bash
   firebase login
   ```

3. Initialize Firebase in your project (if not already done):
   ```bash
   firebase init firestore
   ```
   - Select your existing project: `cestaky-b9dbd`
   - Use the existing `firestore.rules` file
   - Use the existing `firestore.indexes.json` file (if it exists)

4. Deploy the rules:
   ```bash
   firebase deploy --only firestore:rules
   ```

### Option 2: Using Firebase Console

1. Go to [Firebase Console](https://console.firebase.google.com/)
2. Select your project: `cestaky-b9dbd`
3. Go to **Firestore Database** → **Rules** tab
4. Copy the contents of `firestore.rules` file
5. Paste into the rules editor
6. Click **Publish**

## Rules Overview

The new rules allow:
- Authenticated users to read/write their own rides in `rides/{driverName}/trips/{tripId}`
- Authenticated users to access all subcollections (header, fuel, border_crossing, stops)
- Backward compatibility with old `drivers/{driverUid}/cestaky/{tripId}` structure
- Access codes collection remains read-only for authenticated users

## Security Note

The current rules allow any authenticated user to read/write any driver's data. For production, you may want to add additional validation:
- Verify that the `driverName` in the path matches the authenticated user's driver name
- Add role-based access control
- Add data validation rules

## Testing

After deploying the rules, test the application:
1. Login with a driver code
2. Create a new ride
3. Verify that data is saved correctly
4. Check that you can view ride history

If you encounter permission errors, check:
- Rules are deployed correctly
- User is authenticated (anonymous auth is enabled)
- Rules syntax is correct (check Firebase Console for syntax errors)

