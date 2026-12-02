// Supabase connection for sharing + comments. See supabase/SETUP.md.
//
// Both values are safe to commit/host: the anon ("publishable") key is designed to be public, and
// supabase/setup.sql locks the tables down so it can only call the narrow functions defined there.
export const SUPABASE_URL = 'https://pelwyfwyhoockuvgpgdn.supabase.co';       // e.g. 'https://abcdefghijkl.supabase.co'
export const SUPABASE_ANON_KEY = 'sb_publishable_l3-h3XlxNTN8t_ugAOzJHw_v74D55Od';  // Project Settings -> API -> anon / publishable key
