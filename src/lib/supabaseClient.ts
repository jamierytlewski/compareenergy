import { createClient } from '@supabase/supabase-js';

export const supabase = createClient(
	'https://wimhpkxqnpzaueqxewjj.supabase.co',
	'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndpbWhwa3hxbnB6YXVlcXhld2pqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3MzUyNjQzNzYsImV4cCI6MjA1MDg0MDM3Nn0.ziyIDEZIH5OEjes4_AMuiztGPtjKqxQuI5bkp632-uA'
);
