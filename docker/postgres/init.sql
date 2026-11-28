-- Runs once, when the Postgres container starts with an empty data volume.
-- Creates one database per service so no service can read another service's tables.
CREATE DATABASE workflow;
CREATE DATABASE certificate;
CREATE DATABASE notification;
CREATE DATABASE verification;
