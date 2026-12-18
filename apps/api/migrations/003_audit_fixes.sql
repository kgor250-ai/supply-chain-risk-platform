-- V1.0 Audit Fixes: Complete user registration/profile fields + demo/real account separation
ALTER TABLE users ADD COLUMN company_name TEXT;
ALTER TABLE users ADD COLUMN address TEXT;
ALTER TABLE users ADD COLUMN city TEXT;
ALTER TABLE users ADD COLUMN state TEXT;
ALTER TABLE users ADD COLUMN pin_code TEXT;
ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0;

UPDATE users
SET is_demo = 1,
    company_name = COALESCE(company_name, 'Apex Precision Components'),
    address = COALESCE(address, 'Plot 42, Peenya Industrial Area Phase II'),
    city = COALESCE(city, 'Bengaluru'),
    state = COALESCE(state, 'Karnataka'),
    pin_code = COALESCE(pin_code, '560058')
WHERE email LIKE '%@apex-pilot.local';
