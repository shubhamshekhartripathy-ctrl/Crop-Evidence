# Convenience targets. Run `make help`.
.PHONY: help db-up db-down migrate api web test-api build-web

help:
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{print $$1 "  - " $$2}'

db-up: ## Start the local PostGIS database (Docker)
	docker compose up -d db

db-down: ## Stop the database
	docker compose down

migrate: ## Apply Alembic migrations
	cd backend && .venv/bin/alembic upgrade head

api: ## Run the FastAPI dev server on :8000
	cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000

web: ## Run the Vite dev server on :5173
	cd frontend && npm run dev

test-api: ## Run backend tests
	cd backend && .venv/bin/python -m pytest -q

build-web: ## Production build of the PWA
	cd frontend && npm run build
