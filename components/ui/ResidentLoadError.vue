<script setup lang="ts">
defineProps<{ title: string }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <AppState
    role="alert"
    variant="error"
    :title="title"
    message="Check your connection and try again."
    action-label="Retry"
    @retry="$emit('retry')"
  />
</template>
