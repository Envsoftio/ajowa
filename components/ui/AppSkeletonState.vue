<script setup lang="ts">
withDefaults(defineProps<{
  lines?: number
  variant?: 'default' | 'bill' | 'ticket' | 'notice' | 'pass' | 'receipt'
  label?: string
}>(), {
  lines: 3,
  variant: 'default',
  label: 'Loading',
})
</script>

<template>
  <section
    class="app-skeleton-state surface-card"
    :data-shape="variant"
    role="status"
    :aria-label="label"
  >
    <template v-if="variant !== 'default'">
      <div v-if="variant === 'pass'" class="skeleton-code" />
      <div class="skeleton-row">
        <Skeleton width="46%" height="1rem" />
        <Skeleton width="22%" height="1.25rem" />
      </div>
      <div v-if="variant !== 'pass'" class="skeleton-row">
        <Skeleton width="64%" height="0.875rem" />
        <Skeleton v-if="variant === 'bill'" width="24%" height="1.25rem" />
      </div>
      <div v-if="variant === 'ticket'" class="skeleton-row">
        <Skeleton width="40%" height="3rem" />
        <Skeleton width="40%" height="3rem" />
      </div>
      <div v-if="variant !== 'notice'" class="skeleton-row">
        <Skeleton v-for="n in (variant === 'bill' ? 3 : 1)" :key="n" height="2.75rem" />
      </div>
    </template>
    <template v-else>
      <Skeleton width="52%" height="1rem" />
      <Skeleton width="70%" height="2rem" />
      <div class="app-skeleton-state__lines">
        <Skeleton v-for="line in lines" :key="line" width="100%" height="0.9rem" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.app-skeleton-state:not([data-shape="default"]) {
  align-content: space-between;
  gap: 1rem;
  padding: 1rem;
  min-width: 0;
  box-shadow: none;
}

[data-shape="bill"] { min-height: 10.5rem; }
[data-shape="ticket"] { min-height: 16rem; }
[data-shape="receipt"] { min-height: 12rem; }
[data-shape="notice"] { min-height: 5.25rem; }

.skeleton-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.skeleton-code {
  justify-self: center;
  width: min(100%, 18rem, 42dvh);
  aspect-ratio: 1;
  border-radius: var(--radius-md);
  background: var(--color-bg);
}
</style>
