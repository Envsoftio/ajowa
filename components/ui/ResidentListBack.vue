<script setup lang="ts">
const props = defineProps<{ to: string; label: string }>()
const router = useRouter()
const position = useResidentListPosition(props.to)

onBeforeRouteLeave(to => {
  if (to.path !== props.to) position.value = null
})

const goBack = () => {
  if (window.history.state?.back === props.to) router.back()
  else void router.replace(props.to)
}
</script>

<template>
  <button type="button" class="resident-back-link" @click="goBack">
    <i class="pi pi-arrow-left" aria-hidden="true" />
    {{ label }}
  </button>
</template>

<style scoped>
.resident-back-link {
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
}
</style>
