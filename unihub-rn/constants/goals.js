/**
 * goals.js
 *
 * The student's GPA target (Profile → GPA Target). It is stored on the phone
 * and sent with the prediction request, so the GPA screen can show what is
 * needed on the remaining assessments to reach it.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'unihub_gpa_target';

// Accepts "3.5" or "3,5"; returns a number between 0 (exclusive) and 4, or null.
export function parseGpaTarget(text) {
  const n = parseFloat(String(text ?? '').replace(',', '.'));
  return n > 0 && n <= 4 ? Math.round(n * 100) / 100 : null;
}

export async function getGpaTarget() {
  return parseGpaTarget(await AsyncStorage.getItem(KEY));
}

export async function setGpaTarget(value) {
  if (value === null || value === undefined) await AsyncStorage.removeItem(KEY);
  else await AsyncStorage.setItem(KEY, String(value));
}
