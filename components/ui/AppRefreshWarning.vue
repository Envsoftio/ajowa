<script setup lang="ts">
withDefaults(defineProps<{ refreshing: boolean; message?: string }>(), {
  message: 'Update failed. Showing previous results.',
})
defineEmits<{ retry: [] }>()
</script>

<template>
  <div class="refresh-warning" role="status">
    <span>{{ refreshing ? 'Updating…' : message }}</span>
    <Button label="Retry" text :disabled="refreshing" @click="$emit('retry')" />
  </div>
</template>

<style scoped>
.refresh-warning {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-md);
  background: var(--color-warning-soft);
  color: var(--color-text);
  font-size: 0.875rem;
  line-height: 1.4;
}

.refresh-warning :deep(.p-button) {
  flex-shrink: 0;
  min-height: 2.75rem;
}
</style>
