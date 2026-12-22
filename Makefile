IMAGE ?= opshub
TAG ?= 1.0.0
NAMESPACE ?= opshub
RELEASE ?= opshub

.PHONY: help dev test docker-build docker-run compose-up compose-down k8s-dry-run k8s-apply k8s-delete helm-lint helm-template helm-install

help: ## Show available commands
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

dev: ## Start locally with auto-reload
	node --watch src/server.js

test: ## Run automated integration tests
	node --test test/server.test.js

docker-build: ## Build production Docker image
	docker build -t $(IMAGE):$(TAG) .

docker-run: ## Run container locally on http://localhost:8080
	docker run --rm -p 8080:8080 -v opshub_data:/app/data --name opshub $(IMAGE):$(TAG)

compose-up: ## Start with Docker Compose
	docker compose up -d --build

compose-down: ## Stop Docker Compose stack
	docker compose down

k8s-dry-run: ## Preview rendered Kustomize manifests
	kubectl kustomize k8s/

k8s-apply: ## Deploy to Kubernetes via Kustomize
	kubectl apply -k k8s/

k8s-delete: ## Remove Kubernetes resources
	kubectl delete -k k8s/ --ignore-not-found

helm-lint: ## Validate Helm chart
	helm lint helm/opshub

helm-template: ## Render Helm chart manifests
	helm template $(RELEASE) helm/opshub -n $(NAMESPACE)

helm-install: ## Install or upgrade via Helm
	helm upgrade --install $(RELEASE) helm/opshub -n $(NAMESPACE) --create-namespace
