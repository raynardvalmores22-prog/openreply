-- Facebook Pages are stored as connected accounts with their own provider.
ALTER TYPE "InstagramProvider" ADD VALUE IF NOT EXISTS 'FACEBOOK';
