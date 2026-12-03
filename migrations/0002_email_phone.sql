-- Separate email and phone (was a single "contact" field).
-- contact is kept as "phone · email" so older rows and tools still read fine.
ALTER TABLE orders ADD COLUMN email TEXT;
ALTER TABLE orders ADD COLUMN phone TEXT;
