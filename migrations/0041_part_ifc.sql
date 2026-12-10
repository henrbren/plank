-- Seksjoner kan kobles til leilighets-/enhetsrommet (IfcSpace) i BIM-modellen, så ny indeksering kjenner dem igjen.
ALTER TABLE building_parts ADD COLUMN ifc_guid TEXT;
