.PHONY: install frontend build verify typecheck

install:
	cd frontend && npm ci

frontend:
	cd frontend && npm run dev

build:
	cd frontend && npm run build

typecheck:
	cd frontend && npm run typecheck

verify:
	node scripts/run-verify.mjs
