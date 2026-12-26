<script setup lang="ts">
const props = defineProps<{
  pageSize: number
  total: number
  busy: boolean
}>()
const page = defineModel<number>('page', { required: true })
const pageCount = computed(() => Math.ceil(props.total / props.pageSize))
const controls = ref<HTMLElement | null>(null)

const changePage = (next: number) => {
  page.value = next
  controls.value?.closest('.list-page')?.scrollIntoView({ block: 'start' })
}
</script>

<template>
  <nav v-if="pageCount > 1" ref="controls" class="resident-pages" aria-label="Results pages">
    <Button
      aria-label="Previous page"
      icon="pi pi-chevron-left"
      severity="secondary"
      outlined
      :disabled="busy || page <= 1"
      @click="changePage(page - 1)"
    />
    <span aria-live="polite">Page {{ page }} of {{ pageCount }}</span>
    <Button
      aria-label="Next page"
      icon="pi pi-chevron-right"
      severity="secondary"
      outlined
      :disabled="busy || page >= pageCount"
      @click="changePage(page + 1)"
    />
  </nav>
</template>

<style scoped>
.resident-pages {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.875rem;
  font-variant-numeric: tabular-nums;
}

.resident-pages :deep(button) {
  width: 2.75rem;
}
</style>
